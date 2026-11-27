/* 多语言注册表（插件可扩展）
 *
 * 内置 zh / ja / en。插件可以注册自己的语言（比如给韩语角色加 ko）：
 *   window.PetLanguages.register({
 *     code: 'ko', label: '韩语', voice: 'ko-KR-SunHiNeural',
 *     prompt: '韩语口语', flag: '🇰🇷'
 *   });
 * 注册后：右键「说话语言」自动多一项；字幕副行显示该语言译文；
 * TTS 使用该语言的 voice（通过 /api/tts 的 override_voice）。
 */
(function () {
  'use strict';

  const BUILTIN = [
    { code: 'zh', label: '中文', voice: 'zh-CN-XiaoxiaoNeural', prompt: '自然中文口语' },
    { code: 'ja', label: '日语（推荐）', voice: 'ja-JP-NanamiNeural', prompt: '自然日语口语' },
    { code: 'en', label: 'English', voice: 'en-US-AriaNeural', prompt: 'natural spoken English' }
  ];

  const langs = new Map();
  for (const l of BUILTIN) langs.set(l.code, Object.assign({ builtin: true }, l));

  function register(def, fromHost) {
    if (!def || !def.code) return false;
    const code = String(def.code).toLowerCase().replace(/[^a-z0-9_-]/g, '');
    if (!code || code.length > 16) return false;
    langs.set(code, {
      code,
      label: String(def.label || code).slice(0, 24),
      voice: String(def.voice || '').slice(0, 80),
      prompt: String(def.prompt || ('natural ' + code + ' speech')).slice(0, 80),
      builtin: false
    });
    // 同步给主进程，右键「说话语言」菜单自动出现这一项
    if (!fromHost && window.petAPI && window.petAPI.registerLanguage) {
      try { window.petAPI.registerLanguage(Object.assign({}, def, { code })); } catch (e) {}
    }
    return true;
  }

  function get(code) { return langs.get(String(code || '').toLowerCase()) || null; }
  function list() { return Array.from(langs.values()); }
  function codes() { return Array.from(langs.keys()); }
  function voiceFor(code, fallback) {
    const l = get(code);
    return (l && l.voice) || fallback || '';
  }

  window.PetLanguages = { register, get, list, codes, voiceFor };
})();
