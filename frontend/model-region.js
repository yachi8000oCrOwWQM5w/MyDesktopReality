/* 自动取景：测量模型实际包围盒，替代写死的 SEKAI 画布 REGIONS.full。
 *
 * 用户反馈 P0-4：外来模型画布尺寸/锚点不同，套用 SEKAI 经验值会错位（人物被裁/脚不着地），
 * 且没有可视化调校手段。这里按开发者验证过的顶点扫描法自动测量：
 *   - 取 5%–95% 分位，避免单个飘带动画把框撑大
 *   - 可多次采样取并集，覆盖待机抬手后的姿态
 *   - 角色配置里的 region 手动值优先级最高（覆盖自动结果）
 */
'use strict';

function percentile(sorted, p) {
  if (!sorted.length) return 0;
  const i = (sorted.length - 1) * p;
  const lo = Math.floor(i), hi = Math.ceil(i);
  return lo === hi ? sorted[lo] : sorted[lo] + (sorted[hi] - sorted[lo]) * (i - lo);
}

// 从 coreModel 取当前姿态的顶点，返回 {x0,x1,y0,y1}（5%-95% 分位）
function measureOnce(coreModel) {
  try {
    const dm = coreModel.getModel().drawables;
    const xs = [], ys = [];
    for (let i = 0; i < dm.count; i++) {
      const n = dm.vertexCounts[i];
      const pos = dm.vertexPositions[i];
      if (!pos || !n) continue;
      for (let k = 0; k < n * 2; k += 2) {
        xs.push(pos[k]); ys.push(pos[k + 1]);
      }
    }
    if (xs.length < 8) return null;
    xs.sort((a, b) => a - b); ys.sort((a, b) => a - b);
    return {
      x0: percentile(xs, 0.05), x1: percentile(xs, 0.95),
      y0: percentile(ys, 0.05), y1: percentile(ys, 0.95)
    };
  } catch (e) {
    return null;
  }
}

function union(a, b) {
  if (!a) return b;
  if (!b) return a;
  return {
    x0: Math.min(a.x0, b.x0), x1: Math.max(a.x1, b.x1),
    y0: Math.min(a.y0, b.y0), y1: Math.max(a.y1, b.y1)
  };
}

function valid(r) {
  return r && Number.isFinite(r.x0) && Number.isFinite(r.x1) &&
    Number.isFinite(r.y0) && Number.isFinite(r.y1) &&
    (r.x1 - r.x0) > 1 && (r.y1 - r.y0) > 1;
}

// 多次采样取并集。samples 默认 3 次，间隔由调用方的定时器控制（本函数只做一次批量）。
function measure(coreModel, ticks) {
  let r = null;
  const n = Math.max(1, ticks || 3);
  for (let i = 0; i < n; i++) {
    try { coreModel.update && coreModel.update(); } catch (e) {}
    r = union(r, measureOnce(coreModel));
  }
  return valid(r) ? r : null;
}

// 决定最终取景：配置里的手动 region 优先，否则用自动测量值，再否则用内置默认值
function resolve(configuredRegion, measured, fallback) {
  if (valid(configuredRegion)) return configuredRegion;
  if (valid(measured)) return measured;
  return fallback;
}

const ModelRegion = { measureOnce, measure, union, valid, resolve };
if (typeof window !== 'undefined') window.ModelRegion = ModelRegion;
if (typeof module !== 'undefined' && module.exports) module.exports = ModelRegion;
