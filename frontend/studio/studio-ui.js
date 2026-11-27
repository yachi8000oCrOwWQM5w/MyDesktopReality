/* 创作工坊 UI：标签切换 + 奏的旋律工作台 */
(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);

  // ---- 标签切换 ----
  const tabs = $('tabs');
  function showPage(name) {
    for (const b of tabs.querySelectorAll('button')) b.classList.toggle('on', b.dataset.page === name);
    for (const p of document.querySelectorAll('.page')) p.classList.toggle('on', p.id === 'page-' + name);
  }
  tabs.addEventListener('click', (e) => {
    const b = e.target.closest('button[data-page]');
    if (b) showPage(b.dataset.page);
  });

  // 打开时定位到当前角色的页面
  function pageFor(c) {
    if (c === 'mafuyu' || c === 'mizuki') return c;
    if (['ichika', 'saki', 'honami', 'shiho'].includes(c)) return 'leoneed';
    return 'kanade';
  }
  showPage('kanade'); // 先给个默认，异步拿到角色后再切
  if (window.studioAPI && window.studioAPI.getCurrentCharacter) {
    window.studioAPI.getCurrentCharacter().then((c) => { if (c) showPage(pageFor(c)); }).catch(() => {});
    window.studioAPI.onCharacter && window.studioAPI.onCharacter((c) => { if (c) showPage(pageFor(c)); });
  }

  // 本窗口只注入 studioAPI；旧代码写的是 petAPI，导致五个入口全部静默失效。
  const navAPI = (window.studioAPI && (window.studioAPI.openMusic ? window.studioAPI : null))
    || window.petAPI || {};
  // ---- 奏：跳到原包完整作曲台 ----
  $('kd-open').onclick = () => { if (navAPI.openMusic) navAPI.openMusic(); };
  $('kd-synth').onclick = () => { if (navAPI.openSynth) navAPI.openSynth(); };


  // ---- Leo/need：跳到原包完整合奏窗口 ----
  window.__openBand = () => { if (navAPI.openBand) navAPI.openBand(); };
  $('bd-open').onclick = () => window.__openBand();
  $('vz-open').onclick = () => { if (navAPI.openVideo) navAPI.openVideo(); };

  // ---- 真冬：写词本 ----
  $('ly-from-song') && ($('ly-from-song').onclick = () => { if (navAPI.openLyrics) navAPI.openLyrics(); });
  let lyrics = null;
  const lyOut = $('ly-output');
  const lyMsg = $('ly-msg');
  let writingLyrics = false;
  $('ly-write').onclick = async () => {
    const btn = $('ly-write');
    if (writingLyrics) {
      // NEW-P-5: 写词中再点一次即取消，不必等 60 秒超时
      window.studioAPI.cancelLyrics && window.studioAPI.cancelLyrics('default');
      lyMsg.textContent = '已请求取消写词';
      return;
    }
    if (!window.studioAPI || !window.studioAPI.writeLyrics) { lyMsg.textContent = '写词接口不可用'; return; }
    writingLyrics = true;
    const label = btn.textContent;
    btn.textContent = '取消写词'; // NEW-P-5: 写词中提供取消入口
    lyMsg.textContent = '真冬正在想……';
    lyOut.textContent = '';
    try {
      const r = await window.studioAPI.writeLyrics({
        id: 'default', // NEW-P-5: 与宿主 jobs 的 key 对齐，供互斥/取消使用
        topic: $('ly-topic').value.trim(),
        mood: $('ly-mood').value,
        language: $('ly-lang').value,
        style: $('ly-style').value
      });
      if (!r || r.error) { lyMsg.textContent = '写词失败：' + ((r && r.error) || '未知错误'); return; }
      lyrics = r;
      $('ly-title').textContent = '《' + r.title + '》';
      lyOut.className = '';
      lyOut.innerHTML = '';
      for (const v of r.verses) {
        const box = document.createElement('div');
        box.className = 'verse';
        const h = document.createElement('h3');
        h.textContent = v.type;
        box.appendChild(h);
        for (const line of v.lines) {
          const p = document.createElement('p');
          p.textContent = line;
          box.appendChild(p);
        }
        lyOut.appendChild(box);
      }
      if (r.note) {
        const note = document.createElement('div');
        note.className = 'verse';
        note.innerHTML = '<h3>真冬的话</h3><p style="color:var(--muted)">' + r.note.replace(/</g, '&lt;') + '</p>';
        lyOut.appendChild(note);
      }
      lyMsg.textContent = '写好了';
    } catch (e) {
      lyMsg.textContent = '写词失败：' + e.message;
    } finally {
      writingLyrics = false;
      btn.textContent = label;
    }
  };
  $('ly-export').onclick = () => {
    if (!lyrics) { lyMsg.textContent = '先写一首词'; return; }
    const text = '《' + lyrics.title + '》\n\n' + lyrics.verses.map((v) => '【' + v.type + '】\n' + v.lines.join('\n')).join('\n\n') + (lyrics.note ? '\n\n——' + lyrics.note : '');
    const url = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = '真冬的歌词-' + lyrics.title + '.txt';
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
    lyMsg.textContent = '已导出到下载文件夹';
  };
  $('ly-say').onclick = () => {
    if (!lyrics || !lyrics.verses.length) { lyMsg.textContent = '先写一首词'; return; }
    const line = (lyrics.verses.find((v) => /副歌/.test(v.type)) || lyrics.verses[0]).lines[0];
    if (window.studioAPI && window.studioAPI.say) window.studioAPI.say(line, '');
    lyMsg.textContent = '让她念了第一句';
  };

  // 旋律工作台已改为跳转到完整作曲窗口，旧的 generate() 初始化调用已移除。
})();
