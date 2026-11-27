/* P1-8: 角色图标 / 头像缺失时的占位图生成器（纯浏览器端，不依赖 Node）。
 * 挂到 window.CharPlaceholder，供角色管理面板与 renderer 共用。
 * 约定：角色缺图时不再静默回退到 kanade，而是显示「首字母 + 主题色底」的占位图。
 */
(function () {
  'use strict';

  // P1-8: 内置角色主题色（取自 backend/characters/*.json 的 theme）
  var THEMES = {
    kanade: '#7b9cc4', ena: '#d98a9a', mafuyu: '#8fa9c9', miku: '#7fc4c0',
    mizuki: '#d9a8c9', ichika: '#d98a6a', honami: '#e8a5c8', saki: '#f5c518',
    shiho: '#4a90d9', team: '#5c6bc0'
  };

  // P1-8: 内置角色清单——这些角色一定有 assets/icons/<id>.png / assets/avatars/<id>.png
  var BUILTIN = {
    kanade: 1, ena: 1, mafuyu: 1, miku: 1, mizuki: 1,
    ichika: 1, honami: 1, saki: 1, shiho: 1
  };

  var PALETTE = ['#7b9cc4', '#d98a9a', '#7fc4c0', '#d98a6a', '#e8a5c8', '#8fa9c9', '#4a90d9', '#c99a7b'];

  function hash(str) {
    var h = 0, s = String(str || '');
    for (var i = 0; i < s.length; i++) { h = (h * 31 + s.charCodeAt(i)) | 0; }
    return Math.abs(h);
  }

  // P1-8: 取主题色——角色自带 theme 优先；未知 id 用 id 哈希到固定色板，保证同一角色颜色稳定
  function colorFor(id, theme) {
    if (typeof theme === 'string' && /^#[0-9a-fA-F]{3}([0-9a-fA-F]{3})?$/.test(theme.trim())) return theme.trim();
    if (THEMES[id]) return THEMES[id];
    return PALETTE[hash(id) % PALETTE.length];
  }

  // P1-8: 占位图文字——中文取首字，英文取首字母（大写），空 id 用 '?'
  function labelFor(ch) {
    var s = String((ch && (ch.jaName || ch.name || ch.id)) || '').trim();
    if (!s) return '?';
    var c = s.charAt(0);
    return /[a-zA-Z]/.test(c) ? c.toUpperCase() : c;
  }

  // P1-8: 根据底色亮度选黑/白字，避免浅色底（如 saki 的黄色）看不清
  function contrastText(color) {
    var m = /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.exec(String(color || ''));
    if (!m) return '#ffffff';
    var hex = m[1].length === 3 ? m[1].split('').map(function (c) { return c + c; }).join('') : m[1];
    var r = parseInt(hex.slice(0, 2), 16), g = parseInt(hex.slice(2, 4), 16), b = parseInt(hex.slice(4, 6), 16);
    // 相对亮度近似值（sRGB 加权）
    return (r * 299 + g * 587 + b * 114) / 1000 > 170 ? '#1f2430' : '#ffffff';
  }

  function xmlEscape(s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[c];
    });
  }

  // P1-8: 生成 SVG data URL（64x64，圆角矩形底 + 居中文字）
  function svg(label, color) {
    var text = xmlEscape(label || '?');
    var fill = color || PALETTE[0];
    var fg = contrastText(fill);
    var svgText = '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 64 64">' +
      '<rect width="64" height="64" rx="14" fill="' + fill + '"/>' +
      '<text x="32" y="42" text-anchor="middle" font-family="sans-serif" font-size="30" font-weight="600" fill="' + fg + '">' + text + '</text>' +
      '</svg>';
    return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svgText);
  }

  // P1-8: 解析角色该用哪张图。返回 {url, placeholder, missing, label, color}
  // ch 可能来自后端 /api/characters 或 petAPI.listCharacters()，字段尽量宽松读取。
  // opts: {kind:'icon'|'avatar', base:'静态资源根路径，默认空（相对当前页面）'}
  function resolve(ch, opts) {
    opts = opts || {};
    var kind = opts.kind === 'avatar' ? 'avatar' : 'icon';
    var id = String((ch && ch.id) || '');
    var color = colorFor(id, ch && ch.theme);
    var label = labelFor(ch);
    var placeholder = svg(label, color);
    var direct = kind === 'avatar'
      ? ((ch && (ch.avatar || ch.avatarUrl || ch.avatarPath)) || '')
      : ((ch && (ch.icon || ch.iconUrl || ch.iconPath)) || '');
    var missing = false;
    var url = '';

    if (typeof direct === 'string' && direct.trim()) {
      url = direct.trim();
    } else if (BUILTIN[id]) {
      // P1-8: 内置角色的图片路径是确定的；仍由 setImage 的 onerror 兜底到占位图
      url = (opts.base || '') + 'assets/' + (kind === 'avatar' ? 'avatars' : 'icons') + '/' + id + '.png';
    } else {
      // P1-8: 用户包没有可确认的图标路径 → 视为缺图，直接用占位图，不回退 kanade
      missing = true;
      url = placeholder;
    }
    return { url: url, placeholder: placeholder, missing: missing, label: label, color: color };
  }

  // P1-8: 给 <img> 用——先设真实路径，加载失败自动换占位图并打上 data-ph-missing 标记
  function setImage(img, ch, opts) {
    if (!img) return null;
    var r = resolve(ch, opts);
    img.removeAttribute('data-ph-missing');
    img.onerror = function () {
      img.onerror = null;
      img.src = r.placeholder;
      img.setAttribute('data-ph-missing', '1');
    };
    img.src = r.url;
    if (r.missing) img.setAttribute('data-ph-missing', '1');
    return r;
  }

  // P1-8: 缺图标记文案，供面板卡片显示「缺图标 / 缺头像」
  function missingText(ch, opts) {
    var r = resolve(ch, opts);
    if (!r.missing) return '';
    return (opts && opts.kind === 'avatar') ? '缺头像' : '缺图标';
  }

  window.CharPlaceholder = {
    THEMES: THEMES,
    BUILTIN: BUILTIN,
    PALETTE: PALETTE,
    colorFor: colorFor,
    labelFor: labelFor,
    svg: svg,
    resolve: resolve,
    setImage: setImage,
    missingText: missingText
  };
})();
