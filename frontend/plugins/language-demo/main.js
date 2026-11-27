'use strict';
// 插件注册新语言示例：右键「说话语言」会多出「한국어」选项。
// registerLang({code, label, voice, prompt})
//   code   - 语言代码（zh/ja/en 已内置，别重复）
//   label  - 右键菜单显示名
//   voice  - Edge TTS 音色（可留空，用默认）
//   prompt - 翻译提示词，让 LLM 翻得像这门语言的口语
function activate(api) {
  const ok = api.i18n.registerLang({
    code: 'ko',
    label: '한국어（插件示例）',
    voice: 'ko-KR-SunHiNeural',
    prompt: '自然的韩语口语，半语，简短亲切'
  });
  api.log(ok ? '已注册韩语，右键「说话语言」可切换。' : '韩语注册失败（可能已存在）。');
}
module.exports = { activate };
