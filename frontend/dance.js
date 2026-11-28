'use strict';
/* 编舞面板：生成舞单 + 触发主桌宠跳舞 */
(function () {
  const $ = (id) => document.getElementById(id);
  const api = window.danceAPI;
  let plan = null;

  $('gen').onclick = async () => {
    const text = $('prompt').value.trim();
    if (!text) { $('msg').textContent = '先写一句描述'; return; }
    $('msg').textContent = '正在编舞…';
    try {
      const r = await api.choreo(text);
      if (r.error) { $('msg').textContent = r.error; return; }
      plan = r;
      $('plan').innerHTML = '<div class="item"><b>' + esc(plan.title || '未命名') + '</b><span class="muted">'
        + (plan.bpm || 120) + ' BPM · ' + plan.items.length + ' 段</span></div>'
        + plan.items.map((it, i) => '<div class="item"><span>' + (i + 1) + '. ' + esc(it.move || '自定义姿势') + '</span>'
          + '<span class="muted">' + (it.beats || 2) + ' 拍' + (it.face ? ' · ' + esc(it.face) : '') + '</span></div>').join('');
      $('msg').textContent = '编好了，点「开始跳」让她在桌面上跳。';
      $('play').disabled = false;
    } catch (e) { $('msg').textContent = '编舞失败：' + e.message; }
  };

  $('play').onclick = async () => {
    if (!plan) return;
    const r = await api.play(plan);
    $('msg').textContent = r.ok ? '跳起来了！随时点「停」结束。' : (r.error || '启动失败');
  };
  $('stop').onclick = async () => { await api.stop(); $('msg').textContent = '已停。'; };

  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
})();
