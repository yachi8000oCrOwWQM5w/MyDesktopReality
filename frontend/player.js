'use strict';
/* 音乐播放器面板：本地文件播放列表 + 官方网页跳转 + 与聊天指令联动 */
(function () {
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const A = window.playerAPI;
  const audio = $('audio');
  let list = [], current = -1;

  const nameOf = (p) => String(p || '').split(/[\\/]/).pop().replace(/\.[^.]+$/, '');

  function render() {
    $('count').textContent = list.length ? (list.length + ' 首') : '';
    const box = $('list');
    if (!list.length) {
      box.innerHTML = '<div class="empty">还没有歌曲。点「添加本地音乐」选几首。</div>';
    } else {
      box.innerHTML = list.map((p, i) => '<div class="song' + (i === current ? ' on' : '') +
        '" data-i="' + i + '"><span class="name">' + esc(nameOf(p)) + '</span>' +
        '<button class="del" data-del="' + i + '" title="移除">×</button></div>').join('');
      box.querySelectorAll('.song').forEach((el) => {
        el.onclick = (e) => {
          if (e.target.dataset.del != null) {
            list.splice(+e.target.dataset.del, 1);
            if (current >= list.length) current = list.length - 1;
            A.saveList(list); render(); return;
          }
          play(+el.dataset.i);
        };
      });
    }
    $('now').textContent = '当前：' + (current >= 0 && list[current] ? nameOf(list[current]) : '—');
  }

  function publish() {
    A.publish({ song: current >= 0 && list[current] ? nameOf(list[current]) : '', playing: !audio.paused });
  }

  function play(i) {
    if (i < 0 || i >= list.length) return;
    current = i;
    // 按段 URI 编码：路径里的 # ? 空格等不会破坏 file URL
    const p = String(list[i] || '').replace(/\\/g, '/');
    const unc = p.startsWith('//');
    audio.src = 'file://' + (unc ? '' : '/') + p.split('/').map((seg, i) =>
      (unc && i < 2) ? seg : encodeURIComponent(seg)).join('/');
    audio.play().then(publish).catch(() => { publish(); });
    render();
  }

  $('add').onclick = async () => {
    const picked = await A.pick();
    if (!picked || !picked.length) return;
    for (const p of picked) if (!list.includes(p)) list.push(p);
    A.saveList(list);
    if (current < 0) current = 0;
    render();
  };
  $('clear').onclick = () => {
    list = []; current = -1; audio.pause(); audio.src = '';
    A.saveList(list); render(); publish();
  };
  document.querySelectorAll('.sites button').forEach((b) => {
    b.onclick = () => A.openSite(b.dataset.site);
  });
  audio.addEventListener('play', publish);
  audio.addEventListener('pause', publish);
  audio.addEventListener('ended', () => { if (current + 1 < list.length) play(current + 1); else publish(); });

  // 聊天里的语音指令（暂停/继续/下一首/上一首）
  A.onControl((action) => {
    if (action === 'pause') audio.pause();
    else if (action === 'resume') audio.play().catch(() => {});
    else if (action === 'next') play((current + 1) % Math.max(1, list.length));
    else if (action === 'prev') play((current - 1 + list.length) % Math.max(1, list.length));
  });

  A.getList().then((saved) => { list = Array.isArray(saved) ? saved : []; render(); });
})();
