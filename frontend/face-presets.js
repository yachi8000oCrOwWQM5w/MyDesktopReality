/* 参数级表情合成（用户反馈 P1-1）：从少量源表情 + 参数预设合成更多表情。
 *
 * character.json 里可写：
 *   expressions: {
 *     preset: {
 *       "face_sleepy_01": { "PARAM_EYE_L_OPEN": 0.3, "PARAM_EYE_R_OPEN": 0.3, "ParamMouthForm": -0.2 },
 *       "face_trouble_01": { "PARAM_BROW_LY": 0.6 }
 *     }
 *   }
 * 播放 face_sleepy_01 这个"表情"时：先播源表情文件（若存在），
 * 再把 preset 里的参数值以权重叠加到最终参数上。这样 8 个源表情能合成 17 种表达。
 *
 * 叠加策略：base + (target - base) * weight，weight 随表情淡入淡出平滑变化。
 * 对没有 preset 的表情零影响。
 */
'use strict';

function normalizePresets(raw) {
  if (!raw || typeof raw !== 'object') return {};
  const out = {};
  for (const [name, params] of Object.entries(raw)) {
    if (!params || typeof params !== 'object' || Array.isArray(params)) continue;
    const clean = {};
    for (const [id, val] of Object.entries(params)) {
      const n = Number(val);
      if (!Number.isFinite(n)) continue;
      // NEW-R-7: 官方示例用 PARAM_EYE_L_OPEN 这类 snake_case，
      // 统一转成程序内部驼峰名，否则 core.setParameterValueById 静默失败。
      const key = (window.ParamAliases && window.ParamAliases.toCamel)
        ? window.ParamAliases.toCamel(id) : id;
      clean[key] = Math.max(-1, Math.min(1, n));
    }
    if (Object.keys(clean).length) out[name] = clean;
  }
  return out;
}

// 当前生效的预设名与权重（由 renderer 在表情切换时设置）
function createPresetMixer() {
  let presets = {};
  let currentName = '';
  let current = {};   // 当前预设的目标值
  let applied = {};   // 当前实际叠加值（平滑插值）
  let strength = 0;   // 0..1 预设生效强度，跟随表情淡入淡出

  return {
    setPresets(raw) { presets = normalizePresets(raw); current = {}; applied = {}; strength = 0; currentName = ''; },
    // 表情切换时调用；返回这个表情是否有 preset（有则 renderer 不必强求源文件存在）
    select(name) {
      currentName = name || '';
      current = presets[currentName] || {};
      return Object.keys(current).length > 0;
    },
    has(name) { return !!(presets[name] && Object.keys(presets[name]).length); },
    all() { return presets; },
    // 每帧推进：target 强度由 renderer 传入（一般同 faceStrength），dt 秒
    update(targetStrength, dt) {
      strength += ((targetStrength || 0) - strength) * Math.min(1, (dt || 0.016) * 6);
      for (const id of Object.keys(current)) {
        const a = applied[id] === undefined ? 0 : applied[id];
        applied[id] = a + (current[id] - a) * Math.min(1, (dt || 0.016) * 6);
      }
      // 清理不再出现的键，避免残留
      for (const id of Object.keys(applied)) {
        if (!(id in current)) {
          applied[id] *= Math.max(0, 1 - (dt || 0.016) * 6);
          if (Math.abs(applied[id]) < 0.002) delete applied[id];
        }
      }
      return applied;
    },
    // 把预设叠加到 renderer 已经算好的参数表上（原地修改）
    apply(values) {
      if (strength < 0.01) return values;
      for (const [id, v] of Object.entries(applied)) {
        const base = values[id] === undefined ? 0 : values[id];
        values[id] = base + (v - base) * strength;
      }
      return values;
    },
    reset() { current = {}; applied = {}; strength = 0; currentName = ''; }
  };
}

const FacePresets = { normalizePresets, createPresetMixer };
if (typeof window !== 'undefined') window.FacePresets = FacePresets;
if (typeof module !== 'undefined' && module.exports) module.exports = FacePresets;
