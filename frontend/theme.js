// 深夜电台主题：三档 dark / light / auto，存 localStorage，跨窗口同步
'use strict';
(function () {
  const KEY = 'pet.theme';
  function apply(pref) {
    const value = ['dark', 'light', 'auto'].includes(pref) ? pref : 'auto';
    document.documentElement.setAttribute('data-theme', value);
    try { localStorage.setItem(KEY, value); } catch (e) {}
    return value;
  }
  function current() {
    try { return localStorage.getItem(KEY) || 'auto'; } catch (e) { return 'auto'; }
  }
  const listeners = [];
  function notify(pref) { for (const cb of listeners) { try { cb(pref); } catch (e) {} } }
  // 自动注册主进程广播：所有窗口引入 theme.js 即生效，不依赖各页面手动调用
  if (window.petAPI && window.petAPI.onTheme) {
    window.petAPI.onTheme((pref) => { apply(pref); notify(pref); });
  }

  // 角色主题色：切角色时把她的代表色注入到 --accent / --accent-soft，
  // 这样按钮、高亮、边框会跟着变，但正文颜色不变（保证可读性）。
  const ROLE_COLORS = {
    ena: '#d98a9a', honami: '#e8a5c8', ichika: '#d98a6a', kanade: '#7b9cc4',
    mafuyu: '#8fa9c9', miku: '#7fc4c0', mizuki: '#d9a8c9', saki: '#c9a400', shiho: '#4a90d9'
  };
  function applyRole(id) {
    const c = ROLE_COLORS[id];
    if (!c) return;
    const root = document.documentElement;
    root.style.setProperty('--accent', c);
    // 浅色底：把角色色调淡作为 hover / 选中背景
    root.style.setProperty('--accent-soft', c + '22');
    root.style.setProperty('--accent-strong', c);
    try { localStorage.setItem('pet.roleColor', id); } catch (e) {}
  }
  if (window.petAPI && window.petAPI.onCharacterChanged) {
    window.petAPI.onCharacterChanged((id) => applyRole(id));
  }
  // 首次加载向主进程查询当前角色，避免新开的面板颜色不对
  if (window.petAPI && window.petAPI.getCharacter) {
    window.petAPI.getCharacter().then((id) => { if (id) applyRole(id); }).catch(() => {});
  } else {
    try {
      const saved = localStorage.getItem('pet.roleColor');
      if (saved) applyRole(saved);
    } catch (e) {}
  }
  window.PetTheme = {
    apply: function (pref) { const v = apply(pref); notify(v); return v; },
    current: current,
    onChange: function (cb) { if (typeof cb === 'function') listeners.push(cb); }
  };
  apply(current());
})();
