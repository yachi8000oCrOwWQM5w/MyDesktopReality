// 简易 motion3 播放器：解析曲线、按时间采样、层间淡入淡出。
// 结构参考现成桌宠的动作分层思路，代码是重写的最小版。

(function () {
  'use strict';

  function parseSegments(values) {
    const segments = [];
    let start = [values[0], values[1]];
    let i = 2;
    while (i < values.length) {
      const type = values[i];
      if (type === 1) {
        const p1 = [values[i + 1], values[i + 2]];
        const p2 = [values[i + 3], values[i + 4]];
        const p3 = [values[i + 5], values[i + 6]];
        segments.push({ type, p0: start, p1, p2, p3, t0: start[0], t1: p3[0] });
        start = p3;
        i += 7;
      } else {
        const p1 = [values[i + 1], values[i + 2]];
        segments.push({ type, p0: start, p1, t0: start[0], t1: p1[0] });
        start = p1;
        i += 3;
      }
    }
    return { start, segments };
  }

  function evalSegment(seg, t) {
    const span = seg.t1 - seg.t0 || 1e-6;
    const r = Math.max(0, Math.min(1, (t - seg.t0) / span));
    if (seg.type === 0) return seg.p0[1] + (seg.p1[1] - seg.p0[1]) * r;
    if (seg.type === 1) {
      const u = 1 - r;
      return u * u * u * seg.p0[1] + 3 * u * u * r * seg.p1[1] + 3 * u * r * r * seg.p2[1] + r * r * r * seg.p3[1];
    }
    if (seg.type === 2) return seg.p0[1];
    return seg.p1[1];
  }

  class Motion {
    constructor(json) {
      this.duration = Number(json.Meta && json.Meta.Duration) || 1;
      this.loop = !!(json.Meta && json.Meta.Loop);
      this.curves = [];
      for (const curve of json.Curves || []) {
        if (curve.Target !== 'Parameter') continue;
        this.curves.push({ id: curve.Id, parsed: parseSegments(curve.Segments || []) });
      }
    }

    sample(t) {
      const out = {};
      for (const curve of this.curves) {
        const list = curve.parsed.segments;
        if (!list.length) {
          out[curve.id] = curve.parsed.start[1];
          continue;
        }
        if (t <= list[0].t0) {
          out[curve.id] = list[0].p0[1];
          continue;
        }
        let value = list[list.length - 1].p3 ? list[list.length - 1].p3[1] : list[list.length - 1].p1[1];
        for (const seg of list) {
          if (t <= seg.t1) {
            value = evalSegment(seg, t);
            break;
          }
        }
        out[curve.id] = value;
      }
      return out;
    }
  }

  class Layer {
    constructor(defaults) {
      this.defaults = defaults || {};
      this.motion = null;
      this.time = 0;
      this.loop = false;
      this.fade = 0;
      this.fadeTime = 0;
      this.from = null;
      this.last = {};
      this.onEnd = null;
      this.ended = false;
    }

    play(motion, options) {
      const opts = options || {};
      this.from = Object.keys(this.last).length ? Object.assign({}, this.last) : null;
      this.motion = motion;
      this.time = 0;
      this.loop = !!opts.loop;
      this.fade = opts.fade === undefined ? 0.4 : opts.fade;
      this.fadeTime = 0;
      this.onEnd = opts.onEnd || null;
      this.ended = false;
    }

    update(dt) {
      if (!this.motion) return this.last;
      this.time += dt;
      let t = this.time;
      if (t >= this.motion.duration) {
        if (this.loop) {
          this.time = t = t % this.motion.duration;
          if (!this.from) {
            this.from = Object.assign({}, this.last);
            this.fade = 0.3;
            this.fadeTime = 0;
          }
        } else {
          t = this.motion.duration;
          if (!this.ended) {
            this.ended = true;
            const callback = this.onEnd;
            this.onEnd = null;
            if (callback) callback();
          }
        }
      }

      let out = this.motion.sample(t);
      if (this.from && this.fadeTime < this.fade) {
        this.fadeTime += dt;
        let w = Math.min(1, this.fadeTime / this.fade);
        w = w * w * (3 - 2 * w);
        const merged = {};
        const ids = new Set(Object.keys(this.from).concat(Object.keys(out)));
        for (const id of ids) {
          const a = id in this.from ? this.from[id] : (this.defaults[id] || 0);
          const b = id in out ? out[id] : (this.defaults[id] || 0);
          if (/^ParamHand[LR][A-Z]$/.test(id)) {
            merged[id] = w < 0.5 ? a : b;
          } else {
            merged[id] = a + (b - a) * w;
          }
        }
        out = merged;
        if (w >= 1) this.from = null;
      }
      this.last = out;
      return out;
    }
  }

  window.PetMotion = Motion;
  window.PetMotionLayer = Layer;
})();
