'use strict';
/* P1-7: 角色管理面板逻辑。
 * 数据来自 window.petAPI.listCharacters()（主进程角色包 API），并合并后端 /api/characters
 * 以补齐内置角色与来源标记；切换/自检/安装/卸载均走 petAPI。
 */
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

// P1-7: 面板专用 preload 暴露的 API；未用专用 preload 打开时给出友好提示
const host = window.petAPI || window.charManagerAPI || null;
let activeId = '';
let charMap = {};

// P1-7: 内置角色兜底清单（后端未启动时仍能列出；数据与 backend/characters/*.json 一致）
const BUILTIN_FALLBACK = [
  { id: 'kanade', name: '宵崎奏', jaName: '宵崎奏', theme: '#7b9cc4', source: 'builtin', hasModel: true },
  { id: 'ena', name: '东云绘名', jaName: '東雲絵名', theme: '#d98a9a', source: 'builtin', hasModel: true },
  { id: 'mafuyu', name: '朝比奈真冬', jaName: '朝比奈まふゆ', theme: '#8fa9c9', source: 'builtin', hasModel: true },
  { id: 'miku', name: '初音未来', jaName: '初音ミク', theme: '#7fc4c0', source: 'builtin', hasModel: true },
  { id: 'mizuki', name: '晓山瑞希', jaName: '暁山瑞希', theme: '#d9a8c9', source: 'builtin', hasModel: true },
  { id: 'ichika', name: '星乃一歌', jaName: '星乃一歌', theme: '#d98a6a', source: 'builtin', hasModel: true },
  { id: 'honami', name: '望月穗波', jaName: '望月穂波', theme: '#e8a5c8', source: 'builtin', hasModel: true },
  { id: 'saki', name: '天马咲希', jaName: '天馬咲希', theme: '#f5c518', source: 'builtin', hasModel: true },
  { id: 'shiho', name: '日野森志步', jaName: '日野森志歩', theme: '#4a90d9', source: 'builtin', hasModel: true }
];

function log(msg) {
  const box = $('logBox');
  const line = '[' + new Date().toLocaleTimeString() + '] ' + msg + '\n';
  box.textContent = (box.textContent + line).slice(-8000);
}

function baseName(p) {
  return String(p || '').replace(/[\\/]+$/, '').split(/[\\/]/).pop() || '';
}

function isUserPack(ch) {
  return ch && (ch.source === 'pack' || ch.source === 'user' || ch.source === 'user-pack');
}

// P1-7: 列表 = petAPI.listCharacters() + 后端 /api/characters（补内置）+ 硬编码兜底
async function loadCharacters() {
  let list = [];

  if (host && typeof host.listCharacters === 'function') {
    try {
      const r = await host.listCharacters();
      if (Array.isArray(r)) list = r;
      else if (r && Array.isArray(r.characters)) list = r.characters;
    } catch (e) { log('listCharacters 失败：' + e.message); }
  }

  // P1-7: 后端列表带 source(builtin/pack) 与 active，主进程 listCharacters 只给角色包
  try {
    const resp = await fetch('http://127.0.0.1:8000/api/characters', { cache: 'no-store' });
    if (resp.ok) {
      const data = await resp.json();
      if (data && typeof data.active === 'string') activeId = data.active;
      const backend = Array.isArray(data.characters) ? data.characters : [];
      const seen = new Set(list.map((c) => String(c.id)));
      for (const c of backend) {
        if (!c || !c.id) continue;
        const id = String(c.id);
        if (seen.has(id)) {
          const old = list.find((x) => String(x.id) === id);
          // 后端补来源/主题，不覆盖包里已有的图标字段
          if (old) Object.assign(old, { source: old.source || c.source, theme: old.theme || c.theme, jaName: old.jaName || c.jaName });
        } else {
          list.push(c);
          seen.add(id);
        }
      }
    }
  } catch (e) { /* 后端未启动时用兜底数据 */ }

  // P1-7: 硬编码内置项兜底，保证至少能看到内置角色
  for (const b of BUILTIN_FALLBACK) {
    if (!list.some((c) => String(c.id) === b.id)) list.push(Object.assign({}, b));
  }

  // P1-7: 内置优先、用户包在后，同组内按 id 排，列表稳定
  list.sort((a, b) => {
    const ga = isUserPack(a) ? 1 : 0, gb = isUserPack(b) ? 1 : 0;
    if (ga !== gb) return ga - gb;
    return String(a.id).localeCompare(String(b.id));
  });
  return list;
}

// P1-7: 把自检结果 {ok, missing[], warnings[], text} 转成可读文本
function formatCheck(res, ch) {
  if (!res) return '自检接口没有返回结果。';
  const lines = [];
  lines.push(res.ok ? '[通过] 角色包自检：' + ch.id : '[未通过] 角色包自检：' + ch.id);
  if (res.error) lines.push('错误：' + res.error);
  if (Array.isArray(res.missing) && res.missing.length) lines.push('缺失项：' + res.missing.join('、'));
  if (Array.isArray(res.warnings) && res.warnings.length) lines.push('告警：' + res.warnings.join('；'));
  if (res.text && (!res.error || !/找不到角色包/.test(res.error))) lines.push('—— 详情 ——\n' + res.text);
  if (res.error && /找不到角色包/.test(res.error)) lines.push('说明：内置角色随程序提供，自检仅支持用户角色包。');
  return lines.join('\n');
}

function infoLine(ch) {
  const parts = [];
  parts.push('模型 ' + (ch.hasModel ? '有' : '无'));
  parts.push('音色 ' + (ch.voice ? ch.voice : (ch.hasVoice ? '有' : '无')));
  if (ch.personaLen != null) parts.push('人设 ' + (Number(ch.personaLen) || 0) + ' 字');
  if (ch.hasLines === true) parts.push('台词 有');
  if (ch.hasLines === false) parts.push('台词 无');
  return esc(parts.join(' · '));
}

// P1-7: 渲染角色卡片
function render(list, active) {
  charMap = {};
  for (const ch of list) charMap[String(ch.id)] = ch;

  $('list').innerHTML = list.map((ch) => {
    const id = String(ch.id || '');
    const pack = isUserPack(ch);
    const name = ch.name || ch.jaName || id;
    const miss = (window.CharPlaceholder && window.CharPlaceholder.missingText(ch, { kind: 'icon' })) || '';
    return `
      <div class="card" data-id="${esc(id)}">
        <div class="head">
          <img class="avatar" data-icon="${esc(id)}" alt="">
          <div class="meta">
            <h2 title="${esc(name)}">${esc(name)}</h2>
            <div class="cid">${esc(id)}</div>
            <div class="badges">
              <span class="badge">${pack ? '用户包' : '内置'}</span>
              ${id === active ? '<span class="badge on">当前激活</span>' : ''}
              ${miss ? `<span class="badge warn">${esc(miss)}</span>` : ''}
            </div>
          </div>
        </div>
        <div class="info">${infoLine(ch)}</div>
        <div class="actions">
          <button data-act="switch" title="切换主角色">切换到此角色</button>
          <button data-act="validate" title="检查模型/贴图/表情等是否齐全">自检</button>
          ${pack ? '<button class="danger" data-act="uninstall" title="删除该角色包目录">卸载角色</button>' : ''}
        </div>
        <pre class="check" hidden></pre>
      </div>`;
  }).join('');

  // P1-8: 头像走占位图模块；缺图显示占位图而不是静默回退 kanade
  if (window.CharPlaceholder) {
    for (const img of $('list').querySelectorAll('[data-icon]')) {
      const ch = charMap[img.getAttribute('data-icon')];
      if (ch) window.CharPlaceholder.setImage(img, ch, { kind: 'icon' });
    }
  }
}

async function refresh() {
  if (!host) {
    $('list').innerHTML = '<div class="empty">角色接口不可用。<br>请在桌宠主程序内，用「角色管理」入口打开此面板（需要面板专用 preload）。</div>';
    return;
  }
  try {
    const current = await host.getCharacter();
    if (current) activeId = String(current);
  } catch (e) {}
  const list = await loadCharacters();
  if (!list.length) {
    $('list').innerHTML = '<div class="empty">没有找到角色。<br>可点右上角「从文件夹导入角色包」安装用户角色包。</div>';
    return;
  }
  render(list, activeId);
}

$('list').addEventListener('click', async (e) => {
  const btn = e.target.closest('button[data-act]');
  if (!btn || !host) return;
  const card = btn.closest('.card');
  if (!card) return;
  const id = card.getAttribute('data-id');
  const act = btn.getAttribute('data-act');
  const ch = charMap[id] || { id };

  if (act === 'switch') {
    const r = await host.switchCharacter(id);
    log('切换 ' + id + '：' + JSON.stringify(r));
    if (r && r.ok !== false) { activeId = id; await refresh(); }
    else window.alert('切换失败：' + ((r && r.error) || '未知错误'));
  } else if (act === 'validate') {
    const pre = card.querySelector('.check');
    pre.hidden = false;
    pre.textContent = '自检中…';
    const r = await host.validateCharacter(id);
    pre.textContent = formatCheck(r, ch);
    log('自检 ' + id + '：' + JSON.stringify(r));
  } else if (act === 'uninstall') {
    if (!window.confirm('确定卸载角色包「' + id + '」？包目录会被删除。')) return;
    const r = await host.uninstallCharacter(id);
    log('卸载 ' + id + '：' + JSON.stringify(r));
    if (r && r.ok) await refresh();
    else window.alert('卸载失败：' + ((r && r.error) || '未知错误'));
  }
});

$('refresh').onclick = refresh;
$('toggleLog').onclick = () => $('logBox').classList.toggle('show');

// P1-7: 导入面板（路径手动输入为主，文件夹选择为可选增强）
$('import').onclick = () => { $('importBox').classList.remove('hidden'); $('importDir').focus(); };
$('cancelImport').onclick = () => { $('importBox').classList.add('hidden'); $('importMsg').textContent = ''; };
$('browse').onclick = async () => {
  if (!host || typeof host.pickCharacterFolder !== 'function') {
    $('importMsg').textContent = '主进程未提供文件夹选择，请手动粘贴路径。';
    return;
  }
  const dir = await host.pickCharacterFolder();
  if (dir) {
    $('importDir').value = dir;
    if (!$('importId').value.trim()) $('importId').value = baseName(dir);
    $('importMsg').textContent = '';
  }
};
$('doImport').onclick = async () => {
  const dir = $('importDir').value.trim();
  const id = $('importId').value.trim() || baseName(dir);
  if (!dir) { $('importMsg').textContent = '请先填写角色包文件夹路径。'; return; }
  if (!host) { $('importMsg').textContent = '角色接口不可用。'; return; }
  $('importMsg').textContent = '导入中…';
  const r = await host.installCharacter(dir, id);
  log('导入 ' + id + '：' + JSON.stringify(r));
  if (r && r.ok) {
    $('importMsg').textContent = '导入成功：' + id;
    await refresh();
  } else {
    $('importMsg').textContent = '导入失败：' + ((r && r.error) || '未知错误');
  }
};

// NEW-P-9: 面板打开时若从托盘/设置/群聊切了主角色，订阅广播刷新激活徽章。
// 相同 id 不重复 refresh，避免与面板自身切角色后的 refresh 叠加。
if (host && typeof host.onCharacterChanged === 'function') {
  host.onCharacterChanged((id) => {
    const next = String(id || '');
    if (next && next !== activeId) { activeId = next; refresh(); }
  });
}

refresh();
