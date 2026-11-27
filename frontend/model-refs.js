/* 标准 Cubism model3.json 声明解析（用户反馈 P0-3 / P1-2）。
 *
 * 内置模型的 FileReferences.Motions 是空 {}，所以解析结果为空，行为完全不变。
 * 标准导出的模型会把动作/表情登记在 Motions / Expressions 里，本模块据此建映射：
 *   Motions: { Idle: [{File:'motions/idle.motion3.json'}], ... }
 *   Expressions: [{Name:'微笑', File:'expressions/smile.exp3.json'}]
 * 另外支持 .exp3.json：Cubism 官方表情格式（PIXI live2d 可直接 expression() 播放，
 * 这里只做文件解析与映射；exp3 的动作曲线由 motion 层按同名加载时区分扩展名）。
 */
'use strict';

// 从 model3.json 对象提取 { faces: Map, motions: Map }，值为相对 modelDir 的文件名（不含扩展名差异保留）
function parseRefs(json) {
  const faces = new Map();
  const motions = new Map();
  const refs = json && json.FileReferences;
  if (!refs) return { faces, motions };

  // 动作：Motions 既可能是 {Group:[{File}]} 也可能是数组
  constgroups(refs.Motions).forEach((entry) => {
    if (!entry || !entry.File) return;
    const file = String(entry.File);
    const name = file.replace(/^.*[\\/]/, '').replace(/\.(motion3|exp3)\.json$/i, '');
    // 用 group 名和文件名两种 key 都登记，提高命中率
    if (entry.Group) motions.set(entry.Group, file);
    motions.set(name, file);
  });

  // 表情：Expressions 是数组 [{Name, File}]
  (Array.isArray(refs.Expressions) ? refs.Expressions : []).forEach((entry) => {
    if (!entry || !entry.File) return;
    const file = String(entry.File);
    const name = file.replace(/^.*[\\/]/, '').replace(/\.(motion3|exp3)\.json$/i, '');
    if (entry.Name) faces.set(entry.Name, file);
    faces.set(name, file);
  });
  return { faces, motions };
}

function constgroups(motions) {
  if (!motions) return [];
  if (Array.isArray(motions)) {
    return motions.map((m, i) => Object.assign({ Group: '' }, m));
  }
  const out = [];
  for (const [group, list] of Object.entries(motions)) {
    if (!Array.isArray(list)) continue;
    for (const m of list) out.push(Object.assign({ Group: group }, m));
  }
  return out;
}

// 三级解析：显式 map > model3 声明 > 目录名（原样返回）
function resolve(kind, name, explicitMap, refs) {
  if (explicitMap && explicitMap[name]) return explicitMap[name];
  const declared = kind === 'face' ? (refs && refs.faces) : (refs && refs.motions);
  if (declared && declared.has(name)) return declared.get(name);
  return name;
}

const ModelRefs = { parseRefs, resolve };
if (typeof window !== 'undefined') window.ModelRefs = ModelRefs;
if (typeof module !== 'undefined' && module.exports) module.exports = ModelRefs;
