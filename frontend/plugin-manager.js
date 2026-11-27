'use strict';
/* 插件管理窗口：通过 preload 暴露的 pluginManager API 调用主进程 */
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
// preload 把插件 API 挂在 petAPI.pluginManager 下；这里兼容直接暴露 window.pluginManager 的旧写法
const host = (window.petAPI && window.petAPI.pluginManager) || window.pluginManager || null;

async function refresh() {
  if (!host) { $('list').innerHTML = '<div class="empty">插件接口不可用，请在桌宠主程序内打开此窗口。</div>'; return; }
  const list = await host.list();
  if (!list.length) {
    $('list').innerHTML = '<div class="empty">还没有插件。<br>点「打开插件文件夹」，把插件文件夹放进去，再点「刷新列表」。<br>新装的插件默认不启用。</div>';
    return;
  }
  $('list').innerHTML = list.map((p) => `
    <div class="card">
      <div class="row">
        <div class="switch ${p.enabled ? 'on' : ''}" data-id="${esc(p.id)}" title="${p.enabled ? '点击停用' : '点击启用'}"></div>
        <h2>${esc(p.name)}</h2>
        <span class="ver">v${esc(p.version)}</span>
        ${p.builtin ? '<span class="badge">内置示例</span>' : ''}
        ${p.active ? '<span class="badge">运行中</span>' : ''}
      </div>
      <p>${esc(p.description || '（没有说明）')}</p>
      ${p.error ? `<div class="err">${esc(p.error)}</div>` : ''}
      <div class="actions">
        <button data-reload="${esc(p.id)}">重新加载</button>
      </div>
    </div>`).join('');
}

$('list').addEventListener('click', async (e) => {
  if (!host) return;
  const sw = e.target.closest('.switch');
  if (sw) {
    const on = !sw.classList.contains('on');
    const ok = await host.setEnabled(sw.dataset.id, on);
    if (ok) { sw.classList.toggle('on', on); }
    await refresh();
    return;
  }
  const rl = e.target.closest('[data-reload]');
  if (rl) {
    await host.reload(rl.dataset.reload);
    await refresh();
  }
});

$('refresh').onclick = refresh;
$('folder').onclick = () => host && host.openFolder();
$('toggleLog').onclick = async () => {
  if (!host) return;
  const box = $('logBox');
  box.classList.toggle('show');
  if (box.classList.contains('show')) box.textContent = await host.log();
};

refresh();
