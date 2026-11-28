/* 角色包（character packs）：让用户通过放一个文件夹就能新增角色，不改源码。
 *
 * 目录约定（放在数据根目录下的 character-packs/）：
 *   <dataDir>/character-packs/<id>/
 *     character.json     必需，与 backend/characters/*.json 同格式（id/name/persona/model...）
 *     lines.js           可选，与 frontend/characters/*-lines.js 同格式（window.LINES）
 *     icon.ico|png       可选，托盘/窗口图标
 *     avatar.png         可选，群聊头像
 *     outfits.json       可选，换装数组：[{key,label,model}]，model 相对本包目录
 *
 * 设计原则：包即插即用——文件放进目录就生效，不复制、不污染程序目录。
 * 主进程的 ICONS / OUTFITS 查询会增加本模块的回退；后端角色列表会合并包里的角色。
 */
'use strict';
const fs = require('fs');
const path = require('path');

const PACKS_DIR_NAME = 'character-packs';
const SAFE_ID = /^[A-Za-z0-9_-]{1,64}$/;

function packsRoot(dataRoot) {
  return path.join(dataRoot, PACKS_DIR_NAME);
}

function packDir(dataRoot, id) {
  if (!SAFE_ID.test(String(id || ''))) return null;
  return path.join(packsRoot(dataRoot), String(id));
}

// 扫描所有合法角色包，返回 [{id, dir, config, hasLines, hasIcon, hasAvatar, outfits}]
function listPacks(dataRoot) {
  const root = packsRoot(dataRoot);
  const out = [];
  let names = [];
  try { names = fs.readdirSync(root); } catch (e) { return out; }
  for (const name of names) {
    if (!SAFE_ID.test(name)) continue;
    const dir = path.join(root, name);
    try { if (!fs.statSync(dir).isDirectory()) continue; } catch (e) { continue; }
    const cfgPath = path.join(dir, 'character.json');
    let config = null;
    try { config = JSON.parse(fs.readFileSync(cfgPath, 'utf8')); } catch (e) { continue; }
    if (!config || !config.id || !config.name) continue;
    // 包内 id 与目录名必须一致，防止混淆
    if (config.id !== name) continue;
    let outfits = [];
    try {
      const raw = JSON.parse(fs.readFileSync(path.join(dir, 'outfits.json'), 'utf8'));
      if (Array.isArray(raw)) {
        outfits = raw.map((o) => ({
          key: String(o.key || 'default'),
          label: String(o.label || o.key || '默认'),
          model: resolvePackAsset(dir, o.model || config.model || '')
        })).filter((o) => o.model);
      }
    } catch (e) {}
    // P2-2：i18n 名字（ja/zh），缺省回退 name，兼容旧字段 jaName
    const i18n = config.i18n || {};
    const nameZh = String((i18n.zh && i18n.zh.name) || config.name || '');
    const nameJa = String((i18n.ja && i18n.ja.name) || config.jaName || config.name || '');
    // P2-3：版本/依赖声明检查（只告警不阻止加载，老包无声明视为兼容）
    const requires = String(config.requires || '');
    const schema = Number(config.schema) || 1;
    let compat = 'ok';
    if (requires && /[<>=^~]/.test(requires)) {
      const m = />=\s*(\d+)(?:\.(\d+))?/.exec(requires);
      if (m) {
        const need = Number(m[1]) * 100 + Number(m[2] || 0);
        const have = 501; // 当前程序版本基线 5.1
        if (have < need) compat = 'requires ' + requires;
      }
    }
    out.push({
      id: name,
      dir,
      config,
      outfits,
      nameZh, nameJa, schema, requires, compat,
      hasLines: fs.existsSync(path.join(dir, 'lines.js')),
      hasIcon: fs.existsSync(path.join(dir, 'icon.ico')) || fs.existsSync(path.join(dir, 'icon.png')),
      hasAvatar: fs.existsSync(path.join(dir, 'avatar.png'))
    });
  }
  return out;
}

function getPack(dataRoot, id) {
  return listPacks(dataRoot).find((p) => p.id === id) || null;
}

// 把包内的相对资源路径解析成绝对路径；绝对路径原样返回。
// M-3: 解析结果必须仍在本包目录内——outfits.json 的 model / config.model 若写了
// '../..' 或绝对路径，渲染进程会按返回值直接加载，等于拿到包外任意文件的读取面。
// 越界一律回退空串（调用方 filter 掉空 model），手放进目录绕过 install() 的包同样受约束。
function resolvePackAsset(packDirPath, assetPath) {
  const p = String(assetPath || '');
  if (!p) return '';
  const resolved = path.isAbsolute(p) ? path.resolve(p) : path.join(packDirPath, p);
  const base = path.resolve(packDirPath);
  if (resolved !== base && !resolved.startsWith(base + path.sep)) return '';
  return resolved;
}

// 给主进程用：角色包的图标路径（若包提供）
function iconFor(dataRoot, id) {
  const pack = getPack(dataRoot, id);
  if (!pack) return '';
  const ico = path.join(pack.dir, 'icon.ico');
  if (fs.existsSync(ico)) return ico;
  const png = path.join(pack.dir, 'icon.png');
  if (fs.existsSync(png)) return png;
  return '';
}

// 给主进程用：角色包的换装数组（model 已解析为绝对路径）
function outfitsFor(dataRoot, id) {
  const pack = getPack(dataRoot, id);
  return pack ? pack.outfits : [];
}

// 给渲染层用：角色包列表（精简，能被 /api/characters 合并）
function publicList(dataRoot) {
  return listPacks(dataRoot).map((p) => ({
    id: p.id,
    name: p.nameZh || p.id,
    jaName: p.nameJa,
    theme: p.config.theme || '',
    hasModel: !!p.config.model,
    hasVoice: !!p.config.voice,
    voice: p.config.voice || '',
    personaLen: String(p.config.persona || '').length,
    source: 'pack'
  }));
}

// 安装角色包：从源目录复制到 dataDir/character-packs/<id>/。
// 只允许复制 JSON / JS / 图片 / 模型相关文件，拒绝可执行文件和路径穿越。
const ALLOWED_EXT = new Set([
  '.json', '.js', '.png', '.jpg', '.jpeg', '.webp', '.gif', '.ico',
  '.model3.json', '.moc3', '.physics3.json', '.pose3.json', '.motion3.json', '.exp3.json', '.bin'
]);
// 路径穿越检查（对目录和文件都做）——与扩展名检查分开。
// 过去把两者合在 isSafeRel 里、且在判断是不是目录之前调用：目录名（如 model）
// 没有扩展名 → 被判不安全而 continue → 递归永不发生，第三方包子目录全部丢失。
function isSafePath(rel) {
  const parts = rel.replace(/\\/g, '/').split('/');
  return !parts.some((p) => p === '..' || p === '.' || p.includes('\0'));
}
function isSafeRel(rel) {
  if (!isSafePath(rel)) return false;
  const ext = path.extname(rel).toLowerCase();
  return ALLOWED_EXT.has(ext) || rel.endsWith('.model3.json');
}
function install(dataRoot, srcDir, id) {
  const safeId = String(id || '');
  if (!SAFE_ID.test(safeId)) return { ok: false, error: '角色 id 不合法（只允许字母数字、_、-，1-64位）' };
  let resolved;
  try { resolved = path.resolve(String(srcDir || '')); } catch (e) { return { ok: false, error: '源路径无效' }; }
  if (!fs.existsSync(path.join(resolved, 'character.json'))) {
    return { ok: false, error: '源目录缺少 character.json' };
  }
  let cfg;
  try { cfg = JSON.parse(fs.readFileSync(path.join(resolved, 'character.json'), 'utf8')); }
  catch (e) { return { ok: false, error: 'character.json 不是合法 JSON' }; }
  if (cfg.id !== safeId) return { ok: false, error: 'character.json 的 id 与目标 id 不一致' };
  const target = packDir(dataRoot, safeId);
  try {
    fs.mkdirSync(target, { recursive: true });
    // 递归复制：路径穿越检查对目录+文件都做；扩展名检查只作用于文件。
    // 用 lstatSync 并跳过符号链接，防止链接指向包外目录造成逃逸。
    const copy = (from, to) => {
      for (const name of fs.readdirSync(from)) {
        const src = path.join(from, name);
        const dst = path.join(to, name);
        const rel = path.relative(resolved, src);
        if (!isSafePath(rel)) continue;
        const st = fs.lstatSync(src);
        if (st.isSymbolicLink()) continue;
        if (st.isDirectory()) {
          fs.mkdirSync(dst, { recursive: true });
          copy(src, dst);            // 目录：先递归，不做扩展名过滤
          continue;
        }
        if (st.isFile() && isSafeRel(rel)) {
          fs.copyFileSync(src, dst);
        }
      }
    };
    copy(resolved, target);
  } catch (e) {
    return { ok: false, error: '复制失败：' + e.message };
  }
  return { ok: true, id: safeId, dir: target };
}
function uninstall(dataRoot, id) {
  const dir = packDir(dataRoot, id);
  if (!dir) return { ok: false, error: '角色 id 不合法' };
  try { fs.rmSync(dir, { recursive: true, force: true }); return { ok: true, id }; }
  catch (e) { return { ok: false, error: '卸载失败：' + e.message }; }
}

// 用户反馈 P0-7：角色包自检。输出人可读清单，指出缺失/告警，
// 避免"看起来正常、用起来不对"（模型 404 黑屏、表情名拼错静默失效等）。
function validate(dataRoot, id) {
  const pack = getPack(dataRoot, id);
  if (!pack) return { ok: false, error: '找不到角色包：' + id, lines: [] };
  const lines = [];
  const missing = [];
  const warnings = [];
  const cfg = pack.config;
  const say = (label, status, detail) => lines.push(label + '  ' + status + (detail ? '  ' + detail : ''));

  // 模型文件
  const modelRel = (cfg.model && cfg.model.file) || cfg.model || '';
  const modelAbs = typeof modelRel === 'string' ? resolvePackAsset(pack.dir, modelRel) : '';
  if (!modelRel || !fs.existsSync(modelAbs)) {
    missing.push('model');
    say('模型', '缺', modelRel || '未配置');
  } else {
    let size = 0;
    try { size = fs.statSync(modelAbs).size; } catch (e) {}
    say('模型', 'OK', modelRel + (size ? ' (' + (size / 1048576).toFixed(1) + ' MB)' : ''));
    // moc3 / 贴图（从 model3.json 的 FileReferences 读）
    try {
      const j = JSON.parse(fs.readFileSync(modelAbs, 'utf8'));
      const refs = j.FileReferences || {};
      // model3.json 里的引用都相对它自己所在目录（model/），不是包根目录
      const mdir = path.dirname(modelAbs);
      if (refs.Moc) {
        const moc = path.isAbsolute(refs.Moc) ? refs.Moc : path.join(mdir, refs.Moc);
        if (fs.existsSync(moc)) say('Moc', 'OK', refs.Moc);
        else { missing.push('moc3'); say('Moc', '缺', refs.Moc); }
      }
      const texs = Array.isArray(refs.Textures) ? refs.Textures : [];
      let texOk = 0, texSize = 0;
      for (const t of texs) {
        const p = path.isAbsolute(t) ? t : path.join(mdir, t);
        if (fs.existsSync(p)) { texOk++; try { texSize += fs.statSync(p).size; } catch (e) {} }
      }
      if (texs.length) {
        say('贴图', texOk === texs.length ? 'OK' : '缺', texOk + '/' + texs.length + ' 张，共 ' + (texSize / 1048576).toFixed(1) + ' MB');
        if (texOk !== texs.length) missing.push('textures');
        if (texSize > 40 * 1048576) warnings.push('贴图总量超过 40MB，可能掉帧（建议降采样）');
      }
      // 标准声明里的动作/表情文件是否真的存在（报告坑#2：常见无效桩）
      const declared = [];
      const motions = refs.Motions || {};
      for (const list of Object.values(motions)) {
        if (Array.isArray(list)) for (const m of list) if (m && m.File) declared.push(m.File);
      }
      for (const e of (Array.isArray(refs.Expressions) ? refs.Expressions : [])) if (e && e.File) declared.push(e.File);
      let declOk = 0;
      for (const f of declared) {
        const p = path.isAbsolute(f) ? f : path.join(mdir, f);
        if (fs.existsSync(p)) declOk++;
      }
      if (declared.length && declOk !== declared.length) {
        warnings.push('model3 声明的文件有 ' + (declared.length - declOk) + ' 个不存在（已自动忽略）');
      }
    } catch (e) {
      warnings.push('model3.json 解析失败：' + e.message);
    }
  }

  // idleFace / faceMap / motionMap 指向的文件
  const md = modelAbs ? path.dirname(modelAbs) : '';
  // 表情/动作文件解析：与运行时 model-refs.js 的「显式 map > model3 声明 > 目录约定」
  // 三级规则一致。过去只查 faces/<name> 和 <name>.motion3.json，导致写在
  // model3.json Expressions 里的合法 exp3 表情被误报为缺失。
  let declaredRefs = null;
  if (modelAbs) {
    try { declaredRefs = require('./model-refs').parseRefs(JSON.parse(fs.readFileSync(modelAbs, 'utf8'))); }
    catch (e) { /* 解析失败就只用目录约定 */ }
  }
  const checkRef = (name, file, dir) => {
    if (!file) return;
    const candidates = [];
    const declared = dir === 'faces'
      ? (declaredRefs && declaredRefs.faces)
      : (declaredRefs && declaredRefs.motions);
    if (declared && declared.has(file)) {
      const d = declared.get(file);
      candidates.push(path.isAbsolute(d) ? d : path.join(md, d));
    }
    const abs = path.isAbsolute(file) ? file : path.join(md, dir, file);
    candidates.push(abs, abs + '.motion3.json', abs + '.exp3.json');
    if (!candidates.some((p) => fs.existsSync(p))) {
      missing.push(name);
      say(name, '缺', file);
    }
  };
  if (cfg.idleFace) checkRef('待机表情', cfg.idleFace, 'faces');
  const fm = (cfg.expressions && cfg.expressions.map) || cfg.faceMap || {};
  const mm = (cfg.motions && cfg.motions.map) || cfg.motionMap || {};
  for (const [k, v] of Object.entries(fm)) checkRef('表情 ' + k, v, 'faces');
  for (const [k, v] of Object.entries(mm)) checkRef('动作 ' + k, v, 'motions');

  say('图标', pack.hasIcon ? 'OK' : '缺（将用默认）', '');
  say('头像', pack.hasAvatar ? 'OK' : '缺（群聊用占位）', '');
  say('台词', pack.hasLines ? 'OK' : '缺（用通用池）', '');
  lines.unshift('角色包自检：' + id);
  if (warnings.length) lines.push('告警：' + warnings.join('；'));
  lines.push(missing.length ? '结果：不完整，缺 ' + missing.length + ' 项' : '结果：完整');
  return { ok: !missing.length, missing, warnings, lines, text: lines.join('\n') };
}

module.exports = {
  PACKS_DIR_NAME,
  packsRoot,
  packDir,
  listPacks,
  getPack,
  iconFor,
  outfitsFor,
  publicList,
  resolvePackAsset,
  install,
  uninstall,
  validate
};
