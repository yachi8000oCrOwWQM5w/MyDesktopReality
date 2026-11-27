'use strict';
(async function () {
  const box = document.getElementById('list');
  try {
    const res = await window.pluginAPI.invoke('toolbox-example:list-notes');
    // F-P2-64: invoke 可能返回 {ok:false, error}，不能当成空列表显示成「还没有备忘」
    if (!res || res.ok === false) throw new Error((res && res.error) || '读取失败');
    const notes = (res && res.value) || [];
    box.innerHTML = notes.length
      ? '<ul>' + notes.map((n) => '<li>' + String(n).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c])) + '</li>').join('') + '</ul>'
      : '<p>还没有备忘。在聊天里说「/备忘 内容」记一条。</p>';
  } catch (e) {
    box.textContent = '读取失败：' + e.message;
  }
})();
