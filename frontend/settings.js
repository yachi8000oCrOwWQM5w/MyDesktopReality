const API_BASE = 'http://127.0.0.1:8000';
const status = document.getElementById('status');
let loadedJaName = '';  // 保存设置时保留，避免只发 name 抹掉 jaName

function setValue(id, value) {
  const element = document.getElementById(id);
  if (element) element.value = value === undefined || value === null ? '' : String(value);
}

function toggleOpenAITTS() {
  const select = document.getElementById('tts-provider');
  const box = document.querySelector('.openai-tts');
  const provider = select ? select.value : 'edge';
  if (box) box.style.display = (provider === 'openai' || provider === 'minimax') ? '' : 'none';
  // 音量增益、声音克隆是硅基特有的；MiniMax 音色在官网做好后填 ID
  document.querySelectorAll('.openai-tts .sf-only').forEach((el) => {
    el.style.display = provider === 'openai' ? '' : 'none';
  });
}

const SF_BASE = 'https://api.siliconflow.cn/v1';
const SF_MODEL = 'FunAudioLLM/CosyVoice2-0.5B';
const MM_BASE = 'https://api.minimaxi.com';
const MM_MODEL = 'speech-2.8-hd';
function applyTTSPreset(value) {
  if (!value) return;
  const providerSelect = document.getElementById('tts-provider');
  const voiceInput = document.getElementById('tts-voice');
  if (value.startsWith('edge:')) {
    providerSelect.value = 'edge';
    voiceInput.value = value.slice(5);
  } else if (value.startsWith('sf:')) {
    providerSelect.value = 'openai';
    document.getElementById('tts-base').value = SF_BASE;
    document.getElementById('tts-model').value = SF_MODEL;
    // 预设值形如 "sf:FunAudioLLM/CosyVoice2-0.5B:claire"，已含模型名，直接用。
    voiceInput.value = value.slice(3);
  } else if (value.startsWith('minimax:')) {
    providerSelect.value = 'minimax';
    document.getElementById('tts-base').value = MM_BASE;
    document.getElementById('tts-model').value = value.slice(8);
    document.getElementById('tts-lang-boost').value = 'Japanese';
    // 音色 ID 是用户自己在 MiniMax 做好的，不预设
  }
  toggleOpenAITTS();
  status.textContent = '已选预设，记得点保存';
}

function loadSettings(data) {
  setValue('user-name', data.user_name);
  setValue('char-name', data.character && data.character.name);
  loadedJaName = (data.character && data.character.jaName) || '';
  setValue('persona', data.persona);
  setValue('llm-base', data.llm && data.llm.base_url);
  setValue('llm-model', data.llm && data.llm.model);
  setValue('llm-max-tokens', data.llm && data.llm.max_tokens);
  setValue('asr-base', data.asr && data.asr.base_url);
  setValue('asr-model', data.asr && data.asr.model);
  setValue('vision-base', data.vision && data.vision.base_url);
  setValue('vision-model', data.vision && data.vision.model);
  const mem = data.memory || {};
  const embed = data.embedding || {};
  const rerank = data.rerank || {};
  document.getElementById('memory-enabled').checked = !!mem.enabled;
  setValue('embed-base', embed.base_url);
  setValue('embed-model', embed.model);
  setValue('rerank-base', rerank.base_url);
  setValue('rerank-model', rerank.model);
  const status = document.getElementById('memory-status');
  if (status) status.textContent = mem.enabled
    ? ((embed.api_key_configured ? 'Embedding 已配置' : 'Embedding 未配置')
       + ' · ' + (rerank.api_key_configured ? 'Rerank 已配置' : 'Rerank 未配置'))
    : '当前关闭（只走关键词检索）';
  const eh = document.getElementById('embed-key-hint');
  const rh = document.getElementById('rerank-key-hint');
  if (eh) eh.textContent = embed.api_key_hint || '';
  if (rh) rh.textContent = rerank.api_key_hint || '';
  const obs = data.observation || {};
  document.getElementById('observation-enabled').checked = !!obs.enabled;
  document.getElementById('observation-recall').checked = obs.recall_enabled !== false;
  setValue('observation-interval', obs.interval_s || 60);
  setValue('observation-retention', obs.retention_h || 48);
  const tts = data.tts || {};
  setValue('tts-provider', tts.provider || 'edge');
  setValue('tts-voice', tts.voice);
  setValue('tts-zh-voice', tts.zh_voice);
  setValue('tts-rate', tts.rate);
  setValue('tts-volume', tts.volume);
  setValue('tts-base', tts.base_url);
  setValue('tts-model', tts.model);
  setValue('tts-speed', tts.speed);
  setValue('tts-gain', tts.gain);
  setValue('tts-group', tts.group_id);
  setValue('tts-lang-boost', tts.language_boost);
  setValue('tts-emotion', tts.emotion);
  const ttsHint = document.getElementById('tts-key-hint');
  if (ttsHint) ttsHint.textContent = tts.api_key_configured ? ('已保存 ' + (tts.api_key_hint || '')) : '未配置';
  toggleOpenAITTS();
  setValue('triggers', (data.look_triggers || []).join('，'));
  setValue('hotkey', data.hotkey);
  setValue('history', data.history_turns);
  document.getElementById('tts-enabled').checked = !!(data.tts && data.tts.enabled);

  for (const section of ['llm', 'asr', 'vision']) {
    const block = data[section] || {};
    const hint = document.getElementById(section + '-key-hint');
    if (hint) {
      hint.textContent = block.api_key_configured ? ('已保存 ' + (block.api_key_hint || '')) : '未配置';
    }
  }
}

async function loadProviders() {
  const select = document.getElementById('provider-profile');
  if (!select) return;
  try {
    const response = await fetch(API_BASE + '/api/providers');
    const data = await response.json();
    select.innerHTML = '';
    for (const [name, info] of Object.entries(data.profiles || {})) {
      const option = document.createElement('option');
      option.value = name;
      option.textContent = info.label || name;
      select.appendChild(option);
    }
    select.value = data.active || 'campus';
  } catch (error) {
    // 档位读不到时保留空下拉，不影响其它设置
  }
}

const apiDocsBtn = document.getElementById('open-api-docs');
if (apiDocsBtn) {
  apiDocsBtn.addEventListener('click', () => {
    if (window.petAPI && window.petAPI.openApiDocs) window.petAPI.openApiDocs();
  });
}

const providerSwitch = document.getElementById('provider-switch');
if (providerSwitch) {
  providerSwitch.addEventListener('click', async () => {
    const select = document.getElementById('provider-profile');
    const profile = select && select.value;
    if (!profile) return;
    providerSwitch.disabled = true;
    try {
      const response = await fetch(API_BASE + '/api/providers/switch', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ profile: profile })
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'HTTP ' + response.status);
      status.textContent = '已切到：' + profile + '（' + (data.llm || '') + '）';
      // 关键：重新加载设置，让下面的 API 地址/模型/密钥提示同步成新档位的值
      await load();
    } catch (error) {
      status.textContent = '切换失败：' + error.message;
    }
    providerSwitch.disabled = false;
  });
}

async function load() {
  try {
    const response = await fetch(API_BASE + '/api/settings');
    if (!response.ok) throw new Error('HTTP ' + response.status);
    loadSettings(await response.json());
    status.textContent = '设置已读取';
  } catch (error) {
    status.textContent = '读取失败：' + error.message;
  }
}

let saving = false;   // M-7: 保存防重入，连点不再并发重复 POST
async function save() {
  if (saving) return;
  const saveBtn = document.getElementById('save');
  saving = true;
  if (saveBtn) saveBtn.disabled = true;
  try {
  const triggers = document.getElementById('triggers').value
    .split(/[,，]/)
    .map((item) => item.trim())
    .filter(Boolean);

  const payload = {
    user_name: document.getElementById('user-name').value.trim(),
    persona: document.getElementById('persona').value,
    character: { name: document.getElementById('char-name').value, jaName: loadedJaName },
    llm: {
      base_url: document.getElementById('llm-base').value,
      model: document.getElementById('llm-model').value,
      max_tokens: Number(document.getElementById('llm-max-tokens').value) || 800,
      api_key: document.getElementById('llm-key').value
    },
    asr: {
      base_url: document.getElementById('asr-base').value,
      model: document.getElementById('asr-model').value,
      api_key: document.getElementById('asr-key').value
    },
    vision: {
      base_url: document.getElementById('vision-base').value,
      model: document.getElementById('vision-model').value,
      api_key: document.getElementById('vision-key').value
    },
    memory: { enabled: document.getElementById('memory-enabled').checked },
    observation: {
      enabled: document.getElementById('observation-enabled').checked,
      recall_enabled: document.getElementById('observation-recall').checked,
      interval_s: Number(document.getElementById('observation-interval').value) || 60,
      retention_h: Number(document.getElementById('observation-retention').value) || 48
    },
    embedding: {
      base_url: document.getElementById('embed-base').value.trim(),
      model: document.getElementById('embed-model').value.trim(),
      api_key: document.getElementById('embed-key').value
    },
    rerank: {
      base_url: document.getElementById('rerank-base').value.trim(),
      model: document.getElementById('rerank-model').value.trim(),
      api_key: document.getElementById('rerank-key').value
    },
    tts: {
      enabled: document.getElementById('tts-enabled').checked,
      provider: document.getElementById('tts-provider').value,
      voice: document.getElementById('tts-voice').value,
      zh_voice: document.getElementById('tts-zh-voice').value,
      rate: document.getElementById('tts-rate').value,
      volume: document.getElementById('tts-volume').value,
      base_url: document.getElementById('tts-base').value,
      api_key: document.getElementById('tts-key').value,
      model: document.getElementById('tts-model').value,
      speed: document.getElementById('tts-speed').value,
      gain: document.getElementById('tts-gain').value,
      group_id: document.getElementById('tts-group').value,
      language_boost: document.getElementById('tts-lang-boost').value,
      emotion: document.getElementById('tts-emotion').value
    },
    look_triggers: triggers,
    hotkey: document.getElementById('hotkey').value,
    history_turns: Number(document.getElementById('history').value) || 12
  };

  status.textContent = '正在保存…';
  try {
    const response = await fetch(API_BASE + '/api/settings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.detail || data.error || ('HTTP ' + response.status));
    document.getElementById('llm-key').value = '';
    document.getElementById('asr-key').value = '';
    document.getElementById('vision-key').value = '';
    loadSettings(data.settings);
    status.textContent = '已保存，立即生效';
  } catch (error) {
    status.textContent = '保存失败：' + error.message;
  }
  } finally {
    saving = false;
    if (saveBtn) saveBtn.disabled = false;
  }
}

const themeSelect = document.getElementById('theme-select');
if (themeSelect && window.PetTheme) {
  themeSelect.value = window.PetTheme.current();
  themeSelect.addEventListener('change', () => {
    const pref = themeSelect.value;
    window.PetTheme.apply(pref);
    if (window.petAPI && window.petAPI.setTheme) window.petAPI.setTheme(pref);
    status.textContent = '主题已切换';
  });
  window.PetTheme.onChange((pref) => { themeSelect.value = pref; });
}

document.getElementById('save').addEventListener('click', save);
document.getElementById('close').addEventListener('click', () => window.close());

const ttsProviderSelect = document.getElementById('tts-provider');
if (ttsProviderSelect) ttsProviderSelect.addEventListener('change', toggleOpenAITTS);
const ttsPreset = document.getElementById('tts-preset');
if (ttsPreset) ttsPreset.addEventListener('change', () => applyTTSPreset(ttsPreset.value));

const cloneRefresh = document.getElementById('clone-refresh');
if (cloneRefresh) {
  cloneRefresh.addEventListener('click', async () => {
    const list = document.getElementById('clone-list');
    cloneRefresh.disabled = true;
    try {
      const response = await fetch(API_BASE + '/api/tts/clone/list', { method: 'POST' });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'HTTP ' + response.status);
      list.innerHTML = '<option value="">— 选一个音色 —</option>';
      for (const voice of (data.voices || [])) {
        const uri = voice.uri || voice.id || voice;
        const label = voice.customName || voice.name || String(uri).slice(0, 40);
        const option = document.createElement('option');
        option.value = String(uri);
        option.textContent = label;
        list.appendChild(option);
      }
      document.getElementById('clone-hint').textContent = '已加载 ' + (data.voices || []).length + ' 个音色。选中即填入音色框。';
    } catch (error) {
      document.getElementById('clone-hint').textContent = '读取失败：' + error.message;
    }
    cloneRefresh.disabled = false;
  });
}
const cloneList = document.getElementById('clone-list');
if (cloneList) {
  cloneList.addEventListener('change', () => {
    if (!cloneList.value) return;
    document.getElementById('tts-voice').value = cloneList.value;
    document.getElementById('clone-hint').textContent = '已填入音色 ID，记得点保存。';
  });
}
const cloneUpload = document.getElementById('clone-upload');
if (cloneUpload) {
  cloneUpload.addEventListener('click', async () => {
    const fileInput = document.getElementById('clone-file');
    const text = document.getElementById('clone-text').value.trim();
    const name = document.getElementById('clone-name').value.trim() || 'kanade';
    const cloneStatus = document.getElementById('clone-status');
    const setCloneStatus = (msg, kind) => {
      if (cloneStatus) {
        cloneStatus.textContent = msg;
        cloneStatus.style.color = kind === 'error' ? '#d93025' : (kind === 'ok' ? '#1a8c52' : '#888');
      }
      status.textContent = msg;  // 同步到底部状态栏，两处都能看到
    };
    if (!fileInput.files || !fileInput.files[0]) { setCloneStatus('请先选参考音频', 'error'); return; }
    if (!text) { setCloneStatus('请填参考音频的原文', 'error'); return; }
    cloneUpload.disabled = true;
    setCloneStatus('上传中…', 'pending');
    try {
      const form = new FormData();
      form.append('file', fileInput.files[0]);
      form.append('text', text);
      form.append('name', name);
      const response = await fetch(API_BASE + '/api/tts/clone/upload', { method: 'POST', body: form });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'HTTP ' + response.status);
      document.getElementById('tts-voice').value = data.uri;
      document.getElementById('clone-hint').textContent = '上传成功，音色 ID 已填入。记得点保存。';
      setCloneStatus('✓ 上传成功，记得点保存', 'ok');
    } catch (error) {
      setCloneStatus('✗ 上传失败：' + error.message, 'error');
    }
    cloneUpload.disabled = false;
  });
}

const ttsTest = document.getElementById('tts-test');
if (ttsTest) {
  ttsTest.addEventListener('click', async () => {
    const text = (document.getElementById('tts-test-text') || {}).value || 'おはよう。';
    ttsTest.disabled = true;
    status.textContent = '合成中…';
    try {
      const response = await fetch(API_BASE + '/api/tts', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: text })
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.detail || data.error || ('HTTP ' + response.status));
      const b64 = data.audio_base64 || '';
      if (!b64) throw new Error('后端没返回音频');
      const bin = atob(b64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
      const url = URL.createObjectURL(new Blob([bytes], { type: data.content_type || 'audio/mpeg' }));
      const audio = new Audio(url);
      audio.onended = () => { status.textContent = '试听完成'; ttsTest.disabled = false; URL.revokeObjectURL(url); };
      audio.onerror = () => { status.textContent = '音频解码失败'; ttsTest.disabled = false; URL.revokeObjectURL(url); };
      await audio.play();
      status.textContent = '正在播放…';
    } catch (error) {
      status.textContent = '试听失败：' + error.message;
      ttsTest.disabled = false;
    }
  });
}

const clearCache = document.getElementById('tts-clear-cache');
if (clearCache) {
  clearCache.addEventListener('click', async () => {
    try {
      const response = await fetch(API_BASE + '/api/tts/clear-cache', { method: 'POST' });
      const data = await response.json();
      // F-P2-29: 后端失败时不能显示「已清空 0 个」
      if (!response.ok) throw new Error(data.error || data.detail || 'HTTP ' + response.status);
      status.textContent = '已清空 ' + (data.removed || 0) + ' 个缓存文件';
    } catch (error) {
      status.textContent = '清缓存失败：' + error.message;
    }
  });
}

async function loadReactionStats() {
  const label = document.getElementById('reaction-count');
  if (!label) return;
  try {
    const response = await fetch(API_BASE + '/api/reactions');
    const data = await response.json();
    label.textContent = '素材：' + data.assets + ' 张，已分析 ' + data.analyzed + ' 张';
  } catch (error) {
    label.textContent = '素材：读取失败';
  }
}

const importButton = document.getElementById('import-reactions');
if (importButton) {
  importButton.addEventListener('click', async () => {
    importButton.disabled = true;
    importButton.textContent = '导入中…';
    try {
      const response = await fetch(API_BASE + '/api/reactions/import', { method: 'POST' });
      const data = await response.json();
      // F-P2-29: 后端失败时不能显示「新增 undefined 张」
      if (!response.ok) throw new Error(data.error || data.detail || 'HTTP ' + response.status);
      status.textContent = '新增 ' + (data.added || 0) + ' 张，跳过 ' + (data.skipped || 0) + ' 张';
      loadReactionStats();
    } catch (error) {
      status.textContent = '导入失败：' + error.message;
    }
    importButton.disabled = false;
    importButton.textContent = '导入表情包';
  });
}

// ---- 数据目录（密钥/记忆/插件的存放位置）----
const dataDirInput = document.getElementById('data-dir');
const dataDirStatus = document.getElementById('data-dir-status');
let pendingDataDir = '';
async function initDataDir() {
  if (!window.petAPI || !window.petAPI.dataDir || !dataDirInput) return;
  try {
    const info = await window.petAPI.dataDir.get();
    dataDirInput.value = info.dir || '';
    dataDirInput.placeholder = info.configured ? '' : '默认（C 盘用户目录）';
  } catch (e) {}
}
const pickBtn = document.getElementById('data-dir-pick');
if (pickBtn) pickBtn.onclick = async () => {
  const dir = await window.petAPI.dataDir.pick();
  if (dir) { pendingDataDir = dir; dataDirInput.value = dir; dataDirStatus.textContent = '待应用'; }
};
const applyBtn = document.getElementById('data-dir-apply');
if (applyBtn) applyBtn.onclick = async () => {
  const dir = pendingDataDir || dataDirInput.value;
  if (!dir) { dataDirStatus.textContent = '请先选择目录'; return; }
  applyBtn.disabled = true;
  dataDirStatus.textContent = '正在搬运数据…';
  try {
    const r = await window.petAPI.dataDir.set(dir);
    if (!r.ok) { dataDirStatus.textContent = '失败：' + r.error; }
    else {
      const moved = (r.moved || []).join('、') || '无';
      const skipped = (r.skipped || []).length ? '；未覆盖已存在：' + r.skipped.join('、') : '';
      dataDirStatus.textContent = r.same ? '目录未变化' : '已迁移：' + moved + skipped;
      pendingDataDir = '';
      await initDataDir();
      if (!r.same) status.textContent = '数据目录已改，正在重启桌宠以完全生效…';
    }
  } catch (e) { dataDirStatus.textContent = '失败：' + e.message; }
  applyBtn.disabled = false;
};
if (window.petAPI && window.petAPI.onDataDirChanged) {
  window.petAPI.onDataDirChanged(() => initDataDir());
}

// ---- 画画配置（绘名画室，独立保存，不走后端的 /api/settings）----
const paintEls = {
  preset: document.getElementById('paint-model-preset'),
  model: document.getElementById('paint-model'),
  editModel: document.getElementById('paint-edit-model'),
  key: document.getElementById('paint-key'),
  steps: document.getElementById('paint-steps'),
  timeout: document.getElementById('paint-timeout'),
  status: document.getElementById('paint-status')
};
const PRESETS = ['Kwai-Kolors/Kolors', 'OpenMOSS-Team/MOSS-Image', 'Qwen/Qwen-Image'];
async function initPaint() {
  if (!paintEls.preset || !window.petAPI || !window.petAPI.paintConfig) return;
  try {
    const c = await window.petAPI.paintConfig.get();
    paintEls.model.value = c.paintModel || '';
    paintEls.editModel.value = c.paintEditModel || '';
    // F-P1-7: 主进程不再回传明文密钥；只显示掩码占位。留空 = 不修改已有密钥
    window.__paintKeyMask = c.paintKeyMask || '******';
    paintEls.key.value = c.paintKeySet ? window.__paintKeyMask : '';
    paintEls.key.placeholder = c.paintKeySet ? '已设置（留空则不修改）' : '';
    paintEls.steps.value = c.paintSteps || 20;
    paintEls.timeout.value = c.paintTimeout || 180;
    paintEls.preset.value = PRESETS.includes(c.paintModel) ? c.paintModel : 'custom';
  } catch (e) {}
}
if (paintEls.preset) {
  paintEls.preset.onchange = () => {
    if (paintEls.preset.value !== 'custom') paintEls.model.value = paintEls.preset.value;
  };
  const paintSave = document.getElementById('paint-save');
  if (paintSave) paintSave.onclick = async () => {
    const model = (paintEls.model.value || '').trim() || paintEls.preset.value;
    if (model === 'custom') { paintEls.status.textContent = '请填自定义模型名'; return; }
    try {
      const r = await window.petAPI.paintConfig.set({
        paintModel: model,
        paintEditModel: (paintEls.editModel.value || '').trim(),
        // F-P1-7: 显示的是掩码占位（用户没改）时不要回传，main.js 会把"空值"当作不修改
        paintKey: (paintEls.key.value || '').trim() === (window.__paintKeyMask || '******') ? '' : (paintEls.key.value || '').trim(),
        paintSteps: Math.max(1, Math.min(100, Number(paintEls.steps.value) || 20)),
        paintTimeout: Math.max(30, Math.min(600, Number(paintEls.timeout.value) || 180))
      });
      paintEls.status.textContent = r && r.ok ? '已保存' : '保存失败：' + ((r && r.error) || '未知错误');
    } catch (e) { paintEls.status.textContent = '保存失败：' + e.message; }
  };
}

// 每次打开都从最顶部开始：Chromium 会记住同一页面的滚动位置，
// 否则上次滑到下面的选项后，下次打开设置就停在那里，看不到最上面的内容。
if ('scrollRestoration' in history) history.scrollRestoration = 'manual';
window.scrollTo(0, 0);

initDataDir();
/* ===== 按角色管理音色：内置角色 + 角色包统一列出 ===== */
let clonedVoices = [];   // 已从硅基/MiniMax 拉到的克隆音色 [{uri,label}]
let charVoiceCache = []; // /api/characters 的角色列表

function voiceOptions(current) {
  const opts = ['<option value="">跟随默认</option>'];
  // M-8: 属性/文本先转 & 再转 < > "，保持与其它页面 esc() 一致的完整转义
  const escAttr = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const escText = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;');
  const add = (v, label) => opts.push('<option value="' + escAttr(v) + '"'
    + (v === current ? ' selected' : '') + '>' + escText(label) + '</option>');
  // 全局音色（若已设）也作为一个可选项
  const globalVoice = (document.getElementById('tts-voice') || {}).value || '';
  if (globalVoice) add(globalVoice, '全局音色 · ' + globalVoice.slice(0, 28));
  for (const v of clonedVoices) add(v.uri, v.label);
  // 当前角色已有的音色（可能是手动填的 ID、不在克隆列表里）
  if (current && !clonedVoices.some((v) => v.uri === current) && current !== globalVoice) {
    add(current, '当前 · ' + current.slice(0, 36));
  }
  return opts.join('');
}

function renderCharVoices() {
  const box = document.getElementById('char-voice-list');
  if (!box) return;
  if (!charVoiceCache.length) {
    box.innerHTML = '<div class="hint">没有找到角色。角色包放进 character-packs/ 后重启即可出现。</div>';
    return;
  }
  box.innerHTML = charVoiceCache.map((c) => {
    const id = String(c.id || '');
    const name = String(c.name || id);
    const tag = c.source === 'pack' ? '<span class="hint" style="margin-left:6px">角色包</span>' : '';
    const v = String(c.voice || '');
    const short = v ? v.slice(0, 30) + (v.length > 30 ? '…' : '') : '跟随默认';
    const idAttr = id.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');   // M-8: 顺序修正，& 最先
    return '<div class="row" data-char="' + idAttr + '" style="gap:6px">'
      + '<label style="min-width:120px" title="' + idAttr + '">' + name.replace(/&/g, '&amp;').replace(/</g, '&lt;') + tag + '</label>'
      + '<select class="char-voice-sel" data-id="' + idAttr + '" style="flex:1;min-width:150px">' + voiceOptions(v) + '</select>'
      + '<button type="button" class="char-voice-test secondary" data-id="' + idAttr + '">试听</button>'
      + '<span class="hint char-voice-note" style="min-width:52px">' + (v ? short : '—') + '</span>'
      + '</div>';
  }).join('');

  box.querySelectorAll('.char-voice-sel').forEach((sel) => {
    sel.addEventListener('change', async () => {
      const cid = sel.dataset.id, voice = sel.value;
      const note = box.querySelector('[data-char="' + CSS.escape(cid) + '"] .char-voice-note');
      try {
        const response = await fetch(API_BASE + '/api/characters/voice', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ id: cid, voice })
        });
        const data = await response.json();
        if (!response.ok || data.error) throw new Error(data.error || 'HTTP ' + response.status);
        const c = charVoiceCache.find((x) => x.id === cid);
        if (c) c.voice = voice;
        if (note) note.textContent = voice ? (voice.slice(0, 12) + '…') : '—';
        status.textContent = '已保存 ' + (charVoiceCache.find((x) => x.id === cid) || {}).name + ' 的音色';
      } catch (error) {
        if (note) note.textContent = '失败';
        status.textContent = '保存音色失败：' + error.message;
      }
    });
  });

  box.querySelectorAll('.char-voice-test').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const cid = btn.dataset.id;
      const sel = box.querySelector('.char-voice-sel[data-id="' + CSS.escape(cid) + '"]');
      const voice = sel ? sel.value : '';
      const text = '你好，我是' + (charVoiceCache.find((x) => x.id === cid) || {}).name + '。';
      btn.disabled = true;
      try {
        const response = await fetch(API_BASE + '/api/tts', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ text, voice: voice || undefined })
        });
        const data = await response.json();
        if (!response.ok || data.error) throw new Error(data.error || 'HTTP ' + response.status);
        if (data.audio_base64) {
          const audio = new Audio('data:' + (data.content_type || 'audio/mpeg') + ';base64,' + data.audio_base64);
          audio.play();
        }
        status.textContent = '试听：' + text;
      } catch (error) {
        status.textContent = '试听失败：' + error.message;
      }
      btn.disabled = false;
    });
  });
}

async function loadCharVoices() {
  const st = document.getElementById('char-voice-status');
  if (st) st.textContent = '读取角色…';
  // 角色列表（内置 + 角色包）
  try {
    const r = await fetch(API_BASE + '/api/characters');
    const d = await r.json();
    if (!r.ok) throw new Error(d.error || 'HTTP ' + r.status);
    charVoiceCache = d.characters || [];
  } catch (error) {
    charVoiceCache = [];
    if (st) st.textContent = '角色列表读取失败：' + error.message;
    return;
  }
  // 已克隆音色（可选，失败不影响角色列表）
  try {
    const r = await fetch(API_BASE + '/api/tts/clone/list', { method: 'POST' });
    const d = await r.json();
    clonedVoices = (d.voices || []).map((v) => ({
      uri: String(v.uri || v.id || v),
      label: String(v.customName || v.name || (v.uri || v.id || v)).slice(0, 40)
    }));
  } catch (e) { clonedVoices = []; }
  renderCharVoices();
  if (st) st.textContent = charVoiceCache.length + ' 个角色 · ' + clonedVoices.length + ' 个克隆音色';
}

const cvRefresh = document.getElementById('char-voice-refresh');
if (cvRefresh) cvRefresh.addEventListener('click', loadCharVoices);

const obsBriefBtn = document.getElementById('observation-brief');
if (obsBriefBtn) obsBriefBtn.addEventListener('click', async () => {
  const out = document.getElementById('observation-brief-out');
  try {
    const r = await fetch(API_BASE + '/api/observation/brief?hours=2');
    const d = await r.json();
    if (!d.records) { out.textContent = '最近 2 小时还没有观察记录。'; return; }
    const apps = (d.apps || []).map((a) => a.app + ' ' + a.count + '次').join('、');
    const sigs = (d.signals || []).map((s) => s.kind + '：' + s.title).join('\n');
    out.textContent = '共 ' + d.records + ' 条记录。常用：' + apps + (sigs ? '\n关键事件：\n' + sigs : '');
  } catch (e) { out.textContent = '读取失败：' + e.message; }
});

initPaint();
load();
loadProviders();
loadReactionStats();
loadCharVoices();

// 显示程序版本号（与手册版本对应）
if (window.petAPI && window.petAPI.getVersion) {
  window.petAPI.getVersion().then((v) => {
    const el = document.getElementById('app-version');
    if (el && v) el.textContent = 'NightCord#5 v' + v;
  }).catch(() => {});
}
