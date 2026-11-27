/* Cubism .exp3.json 表情格式适配（用户反馈 P1-2）。
 *
 * exp3 是静态参数集 + 淡入淡出时间，没有时间轴曲线：
 *   { Type:"Set", FadeInTime:0.5, FadeOutTime:0.5,
 *     Parameters:[{Id:"ParamEyeLOpen", Value:0.3, Blend:"Set"}] }
 * motion3 播放器需要 Meta.Duration + Curves[{Target,Id,Segments}]。
 * 这里把 exp3 转成"常量曲线"的 motion3 结构，让现有 PetMotion 能播放；
 * blend 语义（Add/Multiply）暂时按 Set 处理——完整支持需要改 PetMotionLayer，
 * 但绝大多数 exp3 用 Set，先覆盖主流情况。
 */
'use strict';

function isExp3(json) {
  return !!(json && (json.Type === 'Set' || json.Type === 'Add' || json.Type === 'Multiply') && Array.isArray(json.Parameters));
}

function toMotion3(exp) {
  const fade = Math.max(0.05, Math.min(2, Number(exp.FadeInTime) || 0.3));
  const curves = [];
  for (const p of (exp.Parameters || [])) {
    if (!p || !p.Id || typeof p.Value !== 'number') continue;
    curves.push({
      Target: 'Parameter',
      Id: p.Id,
      // type 2 (stepped) 常量段：起点 (0,value)，后面保持同值到 duration
      Segments: [0, p.Value, 2, 1, p.Value]
    });
  }
  return {
    Meta: { Duration: Math.max(fade, 1), Loop: true, FadeIn: fade, FadeOut: Math.max(0.05, Number(exp.FadeOutTime) || fade) },
    Curves: curves
  };
}

// loadMotion 里统一调用：不管 motion3 还是 exp3，都返回可播放的 json
function normalizeMotionJson(json) {
  return isExp3(json) ? toMotion3(json) : json;
}

const Exp3Adapter = { isExp3, toMotion3, normalizeMotionJson };
if (typeof window !== 'undefined') window.Exp3Adapter = Exp3Adapter;
if (typeof module !== 'undefined' && module.exports) module.exports = Exp3Adapter;
