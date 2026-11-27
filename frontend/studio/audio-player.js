/* 创作工坊 · WebAudio 演奏器
 * 把音符序列合成声音；支持播放/暂停/停止、进度回调、导出 WAV。
 * 音色是本地合成的电钢/柔和钢琴，不联网、不依赖外部音源。
 */
(function () {
  'use strict';

  function midiHz(m) {
    return 440 * Math.pow(2, (m - 69) / 12);
  }

  class Player {
    constructor() {
      this.ctx = null;
      this.master = null;
      this.timer = null;
      this.playing = false;
      this.startAt = 0;
      this.notes = [];
      this.bpm = 92;
      this.onProgress = null;
      this.onEnd = null;
      this.playedCount = 0;
      this.oscillators = []; // F-P2-54: 记录已调度的 oscillator，停止时逐个停掉
    }

    ensure() {
      if (this.ctx) return;
      const AC = window.AudioContext || window.webkitAudioContext;
      this.ctx = new AC();
      this.master = this.ctx.createGain();
      this.master.gain.value = 0.55;
      // 轻混响感：用一点点延迟反馈模拟空间
      const delay = this.ctx.createDelay(1.0);
      delay.delayTime.value = 0.18;
      const fb = this.ctx.createGain();
      fb.gain.value = 0.22;
      const wet = this.ctx.createGain();
      wet.gain.value = 0.25;
      this.master.connect(this.ctx.destination);
      this.master.connect(delay);
      delay.connect(fb);
      fb.connect(delay);
      delay.connect(wet);
      wet.connect(this.ctx.destination);
      this._delay = delay;
    }

    // 单个音：两个正弦谐波 + 快速衰减包络，接近电钢
    tone(midi, when, dur, vel) {
      // F-P2-54: 跟踪 oscillator，natural end 时自动从列表移除
      const track = (o) => {
        this.oscillators.push(o);
        o.onended = () => {
          const i = this.oscillators.indexOf(o);
          if (i >= 0) this.oscillators.splice(i, 1);
        };
      };
      const ctx = this.ctx;
      const hz = midiHz(midi);
      const g = ctx.createGain();
      g.connect(this.master);
      const peak = Math.max(0.02, Math.min(0.4, 0.28 * (vel || 0.7)));
      const attack = 0.012;
      const release = Math.max(0.12, dur + 0.35);
      g.gain.setValueAtTime(0.0001, when);
      g.gain.exponentialRampToValueAtTime(peak, when + attack);
      g.gain.exponentialRampToValueAtTime(0.0001, when + release);

      const o1 = ctx.createOscillator();
      o1.type = 'sine';
      o1.frequency.value = hz;
      o1.connect(g);
      track(o1); // F-P2-54
      o1.start(when);
      o1.stop(when + release + 0.05);

      const o2 = ctx.createOscillator();
      o2.type = 'sine';
      o2.frequency.value = hz * 2.01; // 轻微失谐，声音更活
      const g2 = ctx.createGain();
      g2.gain.value = 0.22;
      o2.connect(g2);
      g2.connect(g);
      track(o2); // F-P2-54
      o2.start(when);
      o2.stop(when + release + 0.05);
    }

    play(song, fromBeat) {
      this.stop();
      this.ensure();
      if (this.ctx.state === 'suspended') this.ctx.resume();
      this.oscillators = []; // F-P2-54: 上一轮的 oscillator 已由 stop() 停掉
      this.notes = song.notes || [];
      this.bpm = song.meta && song.meta.bpm || 92;
      this.totalBeats = song.meta && song.meta.totalBeats || 60;
      const secPerBeat = 60 / this.bpm;
      const startBeat = fromBeat || 0;
      const base = this.ctx.currentTime + 0.08;
      this.startAt = base - startBeat * secPerBeat;

      for (const n of this.notes) {
        if (n.start + n.dur <= startBeat) continue;
        this.tone(n.midi, this.startAt + n.start * secPerBeat, n.dur * secPerBeat, n.vel);
      }

      this.playing = true;
      const tick = () => {
        if (!this.playing) return;
        const beat = (this.ctx.currentTime - this.startAt) / secPerBeat;
        if (this.onProgress) this.onProgress(beat, this.totalBeats);
        if (beat >= this.totalBeats + 0.4) {
          this.stop(true);
          if (this.onEnd) this.onEnd();
          return;
        }
        this.timer = setTimeout(tick, 80);
      };
      tick();
    }

    pause() {
      if (!this.playing) return;
      const beat = (this.ctx.currentTime - this.startAt) / (60 / this.bpm);
      this.stop();
      // F-P2-54: 由 pause 自己上报暂停位置，stop() 不再把进度条先归零
      if (this.onProgress) this.onProgress(Math.max(0, beat), this.totalBeats || 60);
      return Math.max(0, beat);
    }

    stop(finished) {
      this.playing = false;
      if (this.timer) { clearTimeout(this.timer); this.timer = null; }
      // F-P2-54: 停掉所有已调度但尚未结束的 oscillator
      for (const o of this.oscillators) {
        try { o.stop(); } catch (e) {}
      }
      this.oscillators = [];
      if (this.ctx) {
        try {
          if (this._delay) this._delay.delayTime.value = 0.001;
        } catch (e) {}
      }
      // F-P2-54: stop() 内部不再触发 onProgress(0)，进度语义交给调用方
    }

    // 离线渲染成 WAV（不依赖实时播放）
    async renderWav(song) {
      const sampleRate = 44100;
      const bpm = song.meta && song.meta.bpm || 92;
      const spb = 60 / bpm;
      const totalSec = (song.meta && song.meta.durationSec) || song.meta.totalBeats * spb;
      const length = Math.ceil((totalSec + 1.5) * sampleRate);
      const buffer = new Float32Array(length);

      for (const n of song.notes) {
        const start = Math.floor((n.start * spb) * sampleRate);
        const dur = Math.max(0.12, n.dur * spb + 0.4);
        const end = Math.min(length, start + Math.floor(dur * sampleRate));
        const hz = midiHz(n.midi);
        const peak = 0.26 * (n.vel || 0.7);
        for (let i = start; i < end; i++) {
          const t = (i - start) / sampleRate;
          const env = Math.min(1, t / 0.012) * Math.exp(-t / Math.max(0.12, dur * 0.42));
          buffer[i] += (Math.sin(2 * Math.PI * hz * t) + 0.22 * Math.sin(2 * Math.PI * hz * 2.01 * t)) * env * peak;
        }
      }
      // 归一化
      let max = 0;
      for (let i = 0; i < length; i++) max = Math.max(max, Math.abs(buffer[i]));
      if (max > 0.95) for (let i = 0; i < length; i++) buffer[i] *= 0.95 / max;

      const ab = new ArrayBuffer(44 + length * 2);
      const view = new DataView(ab);
      const str = (off, s) => { for (let i = 0; i < s.length; i++) view.setUint8(off + i, s.charCodeAt(i)); };
      str(0, 'RIFF'); view.setUint32(4, 36 + length * 2, true); str(8, 'WAVE');
      str(12, 'fmt '); view.setUint32(16, 16, true); view.setUint16(20, 1, true);
      view.setUint16(22, 1, true); view.setUint32(24, sampleRate, true);
      view.setUint32(28, sampleRate * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true);
      str(36, 'data'); view.setUint32(40, length * 2, true);
      for (let i = 0; i < length; i++) {
        const s = Math.max(-1, Math.min(1, buffer[i]));
        view.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
      }
      return new Blob([ab], { type: 'audio/wav' });
    }
  }

  window.StudioAudio = { Player, midiHz };
})();
