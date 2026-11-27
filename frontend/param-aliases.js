/* Live2D 参数名兼容层：让非 SEKAI 模型也能眨眼/呼吸/对口型。
 *
 * 背景：项目代码写死 Cubism 2 风格的驼峰参数名（ParamMouthOpenY），
 * 而 Cubism 4 官方导出常用下划线大写（PARAM_MOUTH_OPEN_Y）。
 * 参数不存在时 core.setParameterValueById 静默失败——模型能显示但不眨眼不说话，极难自查。
 *
 * 策略：一次性包裹 core 的读写方法，三级解析：
 *   ① 精确命中（内置角色原样走，零开销零影响）
 *   ② 驼峰 ↔ 下划线大写（ParamMouthOpenY ↔ PARAM_MOUTH_OPEN_Y）
 *   ③ 忽略大小写/分隔符的归一化匹配（兜底）
 * 解析结果带缓存；每个模型实例只安装一次。
 */
'use strict';

function normalize(id) {
  return String(id || '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

// ParamMouthOpenY -> PARAM_MOUTH_OPEN_Y（在驼峰边界插入下划线）
function toSnake(id) {
  return String(id || '')
    .replace(/^Param/i, 'PARAM')
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .toUpperCase();
}

function buildAliasTable(ids, warn) {
  const table = new Map();
  const byNorm = new Map();
  for (const id of ids) {
    byNorm.set(normalize(id), id);
  }
  const miss = [];
  // 程序实际会用到的参数；只有模型缺少精确名时才尝试别名
  const used = [
    'ParamMouthOpenY', 'ParamMouthForm', 'ParamEyeLOpen', 'ParamEyeROpen',
    'ParamEyeLSmile', 'ParamEyeRSmile', 'ParamEyeBallX', 'ParamEyeBallY',
    'ParamBrowLY', 'ParamBrowRY', 'ParamBrowLAngle', 'ParamBrowRAngle',
    'ParamBreath', 'ParamAngleX', 'ParamAngleY', 'ParamAngleZ',
    'ParamBodyAngleX', 'ParamBodyAngleY', 'ParamBodyAngleZ',
    'ParamEyeHlOn', 'ParamFaceShadow', 'ParamCheek'
  ];
  const exact = new Set(ids);
  for (const want of used) {
    if (exact.has(want)) continue;  // 原始名精确存在，内置角色零影响
    const candidates = [toSnake(want), want.toUpperCase()];
    let found = '';
    for (const c of candidates) {
      // 别名必须指向一个"与 want 不同"的真实参数，否则等于没适配
      const hit = byNorm.get(normalize(c));
      if (hit && hit !== want) { found = hit; break; }
    }
    if (found) table.set(want, found);
    else miss.push(want);
  }
  if (typeof warn === 'function' && miss.length) {
    warn('[param-aliases] 模型缺少参数：' + miss.join(', ') + '（对应效果将不可用）');
  }
  return table;
}

// 在 core 上安装别名；返回 {aliases, missing}。重复调用安全（用标记位防重复包裹）。
function installParamAliases(core, warn) {
  if (!core || typeof core.setParameterValueById !== 'function') return { aliases: {}, missing: [] };
  if (core.__wbParamAliasesInstalled) return { aliases: core.__wbAliasTable || {}, missing: [] };
  let ids = [];
  try { ids = core.getModel().parameters.ids || []; } catch (e) {}
  const table = buildAliasTable(ids, warn);
  core.__wbAliasTable = Object.fromEntries(table);
  core.__wbParamAliasesInstalled = true;

  const origSet = core.setParameterValueById.bind(core);
  const origGet = core.getParameterValueById ? core.getParameterValueById.bind(core) : null;
  const resolve = (id) => (table.get(id) || id);
  core.setParameterValueById = (id, value) => origSet(resolve(id), value);
  if (origGet) core.getParameterValueById = (id) => origGet(resolve(id));
  return { aliases: core.__wbAliasTable, missing: [] };
}

// NEW-R-7: snake_case 参数名（PARAM_EYE_L_OPEN）转成程序内部驼峰名（ParamEyeLOpen）。
// face-presets 的官方示例用 snake_case，而 core 写入前只解析驼峰→模型ID；
// 不做这一步，示例配置在内置/驼峰模型上会静默失效。
const SNAKE_TO_CAMEL = {
  PARAM_EYE_L_OPEN: 'ParamEyeLOpen', PARAM_EYE_R_OPEN: 'ParamEyeROpen',
  PARAM_EYE_L_SMILE: 'ParamEyeLSmile', PARAM_EYE_R_SMILE: 'ParamEyeRSmile',
  PARAM_EYE_BALL_X: 'ParamEyeBallX', PARAM_EYE_BALL_Y: 'ParamEyeBallY',
  PARAM_MOUTH_OPEN_Y: 'ParamMouthOpenY', PARAM_MOUTH_FORM: 'ParamMouthForm',
  PARAM_BROW_LY: 'ParamBrowLY', PARAM_BROW_RY: 'ParamBrowRY',
  PARAM_BROW_L_ANGLE: 'ParamBrowLAngle', PARAM_BROW_R_ANGLE: 'ParamBrowRAngle',
  PARAM_BREATH: 'ParamBreath', PARAM_ANGLE_X: 'ParamAngleX', PARAM_ANGLE_Y: 'ParamAngleY',
  PARAM_ANGLE_Z: 'ParamAngleZ', PARAM_CHEEK: 'ParamCheek'
};
function toCamel(id) {
  const key = String(id || '').toUpperCase().replace(/[^A-Z0-9_]/g, '');
  return SNAKE_TO_CAMEL[key] || id;
}

const ParamAliases = { installParamAliases, buildAliasTable, normalize, toSnake, toCamel };
if (typeof window !== 'undefined') window.ParamAliases = ParamAliases;
if (typeof module !== 'undefined' && module.exports) module.exports = ParamAliases;
