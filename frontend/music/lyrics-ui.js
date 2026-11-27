'use strict';
/* 根据曲子写歌词：选曲子 → 本地分析（谱面 / 音频）→ 写词（流式）→ 复制 / 保存。 */
const api = window.lyricsAPI;
const $ = (id) => document.getElementById(id);
const EXT = ['mp3', 'wav', 'flac', 'ogg', 'oga', 'm4a', 'aac', 'opus', 'webm'];
const MAX_BYTES = 100 * 1024 * 1024, MAX_SEC = 15 * 60, MIN_SEC = 8;
const mb = (n) => (n / 1024 / 1024).toFixed(n < 10 * 1024 * 1024 ? 1 : 0) + ' MB';
const mmss = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
const setMsg = (id, t, cls = '') => { const e = $(id); e.textContent = t; e.className = 'msg' + (cls ? ' ' + cls : ''); };
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

let cfg = null;
let source = 'file';                 // file | synth
let file = null, decoded = null;
let synthPiece = null;
let analysis = null, analysisFor = null;
let worker = null, workerJob = 0, cancelAnalysisJob = null;  // cancelAnalysisJob: 取消分析时用它结束挂起的 worker Promise，避免永久挂起
let analyzing = false; // F-P2-57: 解码阶段也要禁用分析按钮，Worker 是到后面才创建的
let genJob = null;
api.onProgress((p) => {
  if (!genJob || p.id !== genJob) return;
  if (p.stage === 'stream') {
    $('genStage').textContent = p.chars ? '已收到 ' + p.chars + ' 字' : '模型思考中…';
    if (p.text != null) { $('out').value = p.text; $('out').scrollTop = $('out').scrollHeight; }
  }
});
const newId = () => 'j' + Date.now() + Math.random().toString(36).slice(2, 7);

/* ---------- 设置 ---------- */
async function loadConfig() {
  cfg = await api.config();
  const pill = $('apiPill');
  if (!cfg || !cfg.hasKey) { pill.textContent = '还没填聊天模型密钥'; pill.className = 'pill bad'; }
  else if (!cfg.model) { pill.textContent = '还没选聊天模型'; pill.className = 'pill bad'; }
  else { pill.textContent = '聊天模型：' + cfg.model; pill.className = 'pill ok'; pill.title = cfg.base; }
  refreshButtons();
}
$('openSettings').onclick = () => api.openSettings();
window.addEventListener('focus', () => loadConfig());

/* ---------- 来源切换 ---------- */
function setSource(s) {
  source = s;
  $('tabFile').classList.toggle('on', s === 'file'); $('tabSynth').classList.toggle('on', s === 'synth');
  $('paneFile').hidden = s !== 'file'; $('paneSynth').hidden = s !== 'synth';
  showAnalysis(analysisFor === s ? analysis : null);
  refreshButtons();
}
$('tabFile').onclick = () => setSource('file');
$('tabSynth').onclick = () => setSource('synth');

function refreshButtons() {
  const ready = !!(analysis && analysisFor === source);
  const busy = !!genJob;
  $('gen').disabled = !ready || busy;
  $('genCancel').disabled = !busy;
  $('genHint').textContent = !ready ? (source === 'synth' ? '先读取合成器作品' : '先选曲子并完成分析') : (!cfg || !cfg.hasKey) ? '还没填密钥：点右上角「设置」' : !cfg.model ? '还没选模型：点右上角「设置」' : '';
  $('analyze').disabled = (!decoded && !file) || !!worker || analyzing; // F-P2-57
  const has = !!$('out').value.trim();
  $('copy').disabled = !has; $('save').disabled = !has; $('checkFit').disabled = !has || !ready;
}
$('out').addEventListener('input', refreshButtons);

/* ---------- 导入文件 ---------- */
function checkFile(f) {
  const ext = (f.name.split('.').pop() || '').toLowerCase();
  if (!EXT.includes(ext) && !/^audio\//.test(f.type)) return `不支持这个格式（.${ext}）。请选择 ${EXT.join(' / ')} 文件。`;
  if (!f.size) return '这个文件是空的。';
  if (f.size > MAX_BYTES) return `文件太大（${mb(f.size)}），本地分析最多 100MB。`;
  return '';
}
function takeFile(f) {
  if (!f) return;
  const bad = checkFile(f);
  if (bad) { setMsg('anaMsg', bad, 'err'); return; }
  cancelAnalysis();
  file = f; decoded = null;
  if (analysisFor === 'file') { analysis = null; analysisFor = null; showAnalysis(null); }
  $('fileInfo').innerHTML = `<b>${esc(f.name)}</b><br><span class="sub">${mb(f.size)}</span>`;
  setMsg('anaMsg', '已选好。点「分析曲子」开始本地分析（不会上传）。');
  refreshButtons();
}
$('pick').onclick = () => $('file').click();
$('file').onchange = () => { takeFile($('file').files[0]); $('file').value = ''; };
const drop = $('drop');
drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('over'); });
drop.addEventListener('dragleave', () => drop.classList.remove('over'));
drop.addEventListener('drop', (e) => { e.preventDefault(); drop.classList.remove('over'); if (e.dataTransfer.files.length) { setSource('file'); takeFile(e.dataTransfer.files[0]); } });

/* ---------- 本地分析 ---------- */
function anaProgress(p, stage) {
  $('anaProg').classList.add('on');
  $('anaBar').style.width = Math.round(p * 100) + '%';
  $('anaStage').textContent = `${stage}… ${Math.round(p * 100)}%`;
}
function anaDone() { $('anaProg').classList.remove('on'); }
function cancelAnalysis() {
  if (worker) { worker.terminate(); worker = null; }
  workerJob++;
  if (cancelAnalysisJob) { const fn = cancelAnalysisJob; cancelAnalysisJob = null; fn(); }
  anaDone(); refreshButtons();
}
$('anaCancel').onclick = () => { cancelAnalysis(); setMsg('anaMsg', '已取消分析。'); };

async function analyzeFile() {
  if (!file || analyzing) return;
  analyzing = true; refreshButtons(); // F-P2-57: 进入即锁定入口，防止大文件并发解码两份
  const myJob = ++workerJob;
  setMsg('anaMsg', '');
  try {
    anaProgress(0.01, '读取文件');
    if (!decoded) {
      const buf = await file.arrayBuffer();
      if (myJob !== workerJob) return;
      anaProgress(0.03, '解码音频');
      try { decoded = await new OfflineAudioContext(1, 1, 44100).decodeAudioData(buf); }
      catch (e) { throw new Error('解码失败：这个文件可能已损坏，或编码格式不受支持。'); }
    }
    if (myJob !== workerJob) return;
    if (decoded.duration < MIN_SEC) throw new Error(`曲子太短（${decoded.duration.toFixed(1)} 秒），至少需要 ${MIN_SEC} 秒。`);
    if (decoded.duration > MAX_SEC) throw new Error(`曲子太长（${mmss(decoded.duration)}），本地分析最多 15 分钟。`);
    $('fileInfo').innerHTML = `<b>${esc(file.name)}</b><br><span class="sub">${mb(file.size)} · ${mmss(decoded.duration)} · ${decoded.numberOfChannels} 声道 ${decoded.sampleRate} Hz</span>`;
    anaProgress(0.04, '转成单声道 22050Hz');
    const sr = 22050;
    const oc = new OfflineAudioContext(1, Math.ceil(decoded.duration * sr), sr);
    const src = oc.createBufferSource(); src.buffer = decoded; src.connect(oc.destination); src.start();
    const mono = (await oc.startRendering()).getChannelData(0).slice();
    if (myJob !== workerJob) return;
    worker = new Worker('lyrics-worker.js');
    refreshButtons();
    const result = await new Promise((resolve, reject) => {
      cancelAnalysisJob = () => reject(Object.assign(new Error('已取消分析'), { canceled: true }));
      worker.onmessage = (e) => {
        const d = e.data;
        if (d.progress != null) anaProgress(0.05 + d.progress * 0.95, d.stage);
        if (d.result) { cancelAnalysisJob = null; resolve(d.result); }
        if (d.error) { cancelAnalysisJob = null; reject(new Error(d.error)); }
      };
      worker.onerror = (e) => { cancelAnalysisJob = null; reject(new Error('分析线程出错：' + (e.message || '未知错误'))); };
      worker.postMessage({ id: myJob, samples: mono, sampleRate: sr }, [mono.buffer]);
    });
    if (myJob !== workerJob) return;
    result.fileName = file.name;
    analysis = result; analysisFor = 'file';
    showAnalysis(result);
    setMsg('anaMsg', `分析完成：${result.sections.length} 个段落，${result.tempo.reliable ? '约 ' + result.tempo.bpm + ' BPM' : '节拍不明显'}，${result.key.text}。`, 'ok');
  } catch (e) {
    if (myJob === workerJob) setMsg('anaMsg', e.message, 'err');
  } finally {
    cancelAnalysisJob = null;
    analyzing = false; // F-P2-57
    if (myJob === workerJob) { if (worker) { worker.terminate(); worker = null; } anaDone(); refreshButtons(); }
  }
}
$('analyze').onclick = analyzeFile;

/* ---------- 合成器作品 ---------- */
function takeSynth(p) {
  if (!p || p.error) {
    $('synthBox').className = 'empty';
    $('synthBox').innerHTML = esc(p && p.error ? p.error : '没有可用的合成器作品。');
    if (analysisFor === 'synth') { analysis = null; analysisFor = null; showAnalysis(null); }
    refreshButtons();
    return;
  }
  setSource('synth');
  try {
    const parsed = Jianpu.parse(p.text);
    const r = LyricsAnalysis.analyzeScore(parsed, p.text);
    r.title = p.title || '';
    synthPiece = p; analysis = r; analysisFor = 'synth';
    $('synthBox').className = '';
    $('synthBox').innerHTML = `<span class="source-tag">输入来自当前合成器作品</span><div><b>${esc(p.title || '（未命名）')}</b>${p.mine ? ' <span class="sub">· 她写的曲子</span>' : ''}</div>` +
      `<div class="sub">${esc(r.key.text)} · ${esc(r.meter.text)} · ♩=${r.tempo.bpm} · ${r.bars} 小节 · ${r.phrases.length} 个乐句 · ${r.noteCount} 个音</div>`;
    showAnalysis(r);
    setMsg('anaMsg', '已读取合成器作品的谱面数据（本地完成，没有上传）。', 'ok');
  } catch (e) {
    analysis = null; analysisFor = null; showAnalysis(null);
    $('synthBox').className = 'empty'; $('synthBox').textContent = '这首作品用不了：' + e.message;
    setMsg('anaMsg', e.message, 'err');
  }
  refreshButtons();
}
api.onSource((s) => { if (s && s.kind === 'synth') takeSynth(s); });
$('readSynth').onclick = async () => {
  setMsg('anaMsg', '正在向合成器读取当前作品…');
  const r = await api.synthCurrent();
  if (r && r.error) { setMsg('anaMsg', r.error, 'err'); return; }
  takeSynth(r);
};

/* ---------- 显示分析结果 ---------- */
function showAnalysis(a) {
  $('resultCard').hidden = !a;
  if (!a) return;
  const chips = [];
  if (a.kind === 'audio') {
    $('resultSrc').textContent = '来源：导入的音乐文件（本地分析）';
    chips.push(['时长', mmss(a.duration)], ['速度', a.tempo.reliable ? a.tempo.bpm + ' BPM' : '不明显'], ['拍号', a.meter.text], ['调性', `${a.key.text}（${Math.round(a.key.confidence * 100)}%）`], ['段落', a.sections.length + ' 个']);
    $('tbl').innerHTML = '<tr><th>段落（推测）</th><th>重复</th><th>时间</th><th>小节</th><th>力度</th><th>节奏</th><th>建议</th></tr>' +
      a.sections.map((s) => `<tr><td>${esc(s.label)}</td><td>${esc(s.repeat)}</td><td>${s.time}</td><td>${s.bars ?? '–'}</td><td>${s.energyLevel}</td><td>${s.density}</td><td>${s.instrumental ? '器乐/不写' : `${s.lines} 行 × ${s.syllables} 字`}</td></tr>`).join('');
    $('method').innerHTML = `<b>分析方式：</b>${esc(a.method)}。<br>整体：${esc(a.mood.join('；'))}。<br>` + a.notes.map(esc).join('<br>');
  } else {
    $('resultSrc').textContent = '来源：合成器作品（谱面数据）';
    chips.push(['调号', a.key.text], ['拍号', a.meter.text], ['速度', '♩=' + a.tempo.bpm], ['长度', `${a.bars} 小节 · ${a.duration} 秒`], ['乐句', a.phrases.length + ' 句']);
    $('tbl').innerHTML = '<tr><th>#</th><th>段落</th><th>旋律型</th><th>小节</th><th>音符数＝字数</th><th>时值（拍）</th><th>音高</th></tr>' +
      a.phrases.map((p) => `<tr><td>${p.no}</td><td>${esc(p.section)}</td><td>${esc(p.repeat)}</td><td>${p.bar}</td><td><b>${p.syllables}</b></td><td>${esc(p.rhythm)}</td><td>${esc(p.degrees)}</td></tr>`).join('');
    $('method').innerHTML = `<b>分析方式：</b>${esc(a.method)}。<br>段落依据：${esc(a.sectionSource)}；${esc(a.key.mode)}；节奏感：${esc(a.rhythmFeel)}。`;
  }
  $('chips').innerHTML = chips.map(([k, v]) => `<span class="chip">${k} <b>${esc(v)}</b></span>`).join('');
  drawViz(a);
}
function drawViz(a) {
  const c = $('viz'), g = c.getContext('2d'), W = c.width, H = c.height;
  g.clearRect(0, 0, W, H);
  g.font = '20px "Microsoft YaHei UI", sans-serif'; g.textBaseline = 'top';
  if (a.kind === 'audio') {
    const T = a.duration;
    for (const s of a.sections) {
      const x0 = s.start / T * W, x1 = s.end / T * W;
      g.fillStyle = '#9b8bd455'; g.fillRect(x0, 0, x1 - x0, H);
      g.fillStyle = '#4a3f69'; g.fillText(s.label, x0 + 6, 6);
      g.strokeStyle = '#ffffff'; g.lineWidth = 3; g.beginPath(); g.moveTo(x0, 0); g.lineTo(x0, H); g.stroke();
    }
    const mx = Math.max(...a.curve, 1e-6);
    g.strokeStyle = '#7f6bc4'; g.lineWidth = 2; g.beginPath();
    a.curve.forEach((v, i) => { const x = i / (a.curve.length - 1) * W, y = H - 8 - v / mx * (H - 44); i ? g.lineTo(x, y) : g.moveTo(x, y); });
    g.stroke();
  } else {
    const T = a.totalBeats || 1;
    a.phrases.forEach((p, i) => {
      const x0 = p.startBeat / T * W, x1 = (p.startBeat + p.beats) / T * W;
      g.fillStyle = i % 2 ? '#a59ddb88' : '#7f76bd88'; g.fillRect(x0 + 1, 36, Math.max(2, x1 - x0 - 2), H - 46);
      g.fillStyle = '#4a3f69'; g.fillText(String(p.syllables), x0 + 5, 40);
    });
    let last = '';
    a.phrases.forEach((p) => { if (p.section !== last) { last = p.section; const x = p.startBeat / T * W; g.fillStyle = '#4a3f69'; g.fillText(p.section, x + 4, 6); } });
  }
}

/* ---------- 写词 ---------- */
$('gen').onclick = async () => {
  if (!analysis || analysisFor !== source) return;
  await loadConfig();
  if (!cfg || !cfg.hasKey) { setMsg('genMsg', '还没有设置聊天模型的密钥：点右上角「设置」。', 'err'); return; }
  if (!cfg.model) { setMsg('genMsg', '还没有设置聊天模型：点右上角「设置」。', 'err'); return; }
  const a = analysis;
  const brief = LyricsAnalysis.promptBrief(a) + (a.kind === 'score' && a.title ? `\n作品名：${a.title}` : '');
  setMsg('genMsg', ''); setMsg('outMsg', '');
  $('fit').classList.remove('on');
  $('genProg').classList.add('on');
  const id = newId();
  genJob = id;
  refreshButtons();
  try {
    $('genStage').textContent = '等待模型开始写…';
    $('out').value = '';
    const r = await api.run({
      id, kind: a.kind, brief,
      theme: $('theme').value.trim(), language: $('language').value,
      style: $('style').value.trim(), extra: $('extra').value.trim()
    });
    if (genJob !== id) return;
    if (r.ok) {
      $('out').value = r.text.trim();
      $('outMeta').textContent = `${r.model} · ${r.seconds} 秒`;
      setMsg('genMsg', `写好了（${a.kind === 'score' ? '依据合成器作品的谱面数据' : '依据本地分析'}）。`, 'ok');
      checkFit();
      api.done(titleOf($('out').value));
    } else {
      setMsg('genMsg', r.canceled ? '已取消。' : (r.error || '未知错误'), r.canceled ? '' : 'err');
    }
  } catch (e) {
    if (genJob === id) setMsg('genMsg', e.message, 'err');
  } finally {
    if (genJob === id) { genJob = null; $('genProg').classList.remove('on'); refreshButtons(); }
  }
};
$('genCancel').onclick = () => {
  if (!genJob) return;
  api.cancel(genJob);
  genJob = null;
  $('genProg').classList.remove('on');
  setMsg('genMsg', '已取消。');
  refreshButtons();
};

// 关闭窗口时，在飞的写词请求要一并取消：主进程的流式请求不会随窗口销毁自动停止（会白白跑到计费完）
window.addEventListener('beforeunload', () => { if (genJob) { api.cancel(genJob); genJob = null; } });

/* ---------- 歌词：标题、复制、保存、对拍检查 ---------- */
function titleOf(t) { const m = /^\s*标题[:：]\s*(.+)$/m.exec(t); return m ? m[1].trim().replace(/[《》]/g, '').slice(0, 40) : ''; }
$('copy').onclick = async () => { await api.copy($('out').value); setMsg('outMsg', '已复制到剪贴板。', 'ok'); };
$('save').onclick = async () => {
  const name = titleOf($('out').value) || (analysis && analysis.kind === 'score' && analysis.title) || (file ? file.name.replace(/\.[^.]+$/, '') + ' 歌词' : '歌词');
  const r = await api.save({ name, text: $('out').value });
  if (r && r.ok) setMsg('outMsg', '已保存：' + r.path, 'ok');
  else if (r && r.canceled) setMsg('outMsg', '已取消保存。');
  else setMsg('outMsg', (r && r.error) || '保存失败', 'err');
};
function countUnits(line, lang) {
  if (lang === 'en') return (line.toLowerCase().match(/[aeiouy]+/g) || []).length;
  if (lang === 'ja') return (line.match(/[ぁ-ゖァ-ヺー一-鿿]/g) || []).length - (line.match(/[ゃゅょャュョぁぃぅぇぉァィゥェォ]/g) || []).length;
  return (line.match(/[一-鿿ぁ-ヿ]/g) || []).length + (line.match(/[A-Za-z]+/g) || []).length;
}
function parseLyrics(t) {
  const secs = []; let cur = null;
  for (const raw of t.split(/\r?\n/)) {
    const l = raw.trim();
    if (!l || /^标题[:：]/.test(l)) continue;
    const h = /^【(.+?)】/.exec(l) || /^\[(.+?)\]$/.exec(l);
    if (h) { cur = { name: h[1], lines: [] }; secs.push(cur); continue; }
    if (/^[（(]器乐[)）]$/.test(l)) continue;
    if (!cur) { cur = { name: '', lines: [] }; secs.push(cur); }
    cur.lines.push(l);
  }
  return secs;
}
function checkFit() {
  if (!analysis || !$('out').value.trim()) return;
  const lang = $('language').value, secs = parseLyrics($('out').value), rows = [];
  if (analysis.kind === 'score') {
    const lines = secs.flatMap((s) => s.lines);
    analysis.phrases.forEach((p, i) => {
      const l = lines[i];
      const n = l ? countUnits(l, lang) : 0;
      rows.push(`<div class="${l && n === p.syllables ? 'ok' : 'off'}">乐句${p.no}：${p.syllables} 个音 · ${l ? `${n} 字「${esc(l)}」` : '没有对应的歌词行'}</div>`);
    });
    if (lines.length > analysis.phrases.length) rows.push(`<div class="off">多出 ${lines.length - analysis.phrases.length} 行歌词</div>`);
  } else {
    for (const s of analysis.sections) {
      const got = secs.find((x) => x.name.replace(/\s/g, '') === s.label);
      if (s.instrumental) { rows.push(`<div class="ok">${esc(s.label)}：器乐段${got && got.lines.length ? `（写了 ${got.lines.length} 行）` : ''}</div>`); continue; }
      if (!got) { rows.push(`<div class="off">${esc(s.label)}：歌词里没找到这一段</div>`); continue; }
      const [lo, hi] = s.syllables.split('–').map(Number);
      const counts = got.lines.map((l) => countUnits(l, lang));
      const inRange = counts.filter((n) => n >= lo - 2 && n <= hi + 2).length;
      rows.push(`<div class="${got.lines.length === s.lines && inRange === counts.length ? 'ok' : 'off'}">${esc(s.label)}：${got.lines.length}/${s.lines} 行，每行 ${counts.join('、')} 字（建议 ${s.syllables}）</div>`);
    }
  }
  $('fit').innerHTML = `<div class="sub">对照${analysis.kind === 'score' ? '每个乐句的音符数' : '分析建议的行数和字数'}（${lang === 'ja' ? '日语按假名粗略计数' : lang === 'en' ? '英语按元音组粗略估算音节' : '中文按字数'}）：</div>` + rows.join('');
  $('fit').classList.add('on');
}
$('checkFit').onclick = checkFit;

loadConfig();
refreshButtons();
