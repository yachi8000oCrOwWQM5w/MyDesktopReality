/* 按需台词翻译（带缓存）：把中文台词翻成当前朗读语言。
 * 插件注册的语言也能用——只要把 prompt 传进来（如"自然韩语口语"）。
 */
(function () {
  'use strict';

  const cache = new Map();          // key: to|text → promise（去重并发）
  const MAX = 300;

  function cacheKey(text, to) {
    const k = String(to) + '|' + String(text);
    if (cache.size > MAX) {
      const first = cache.keys().next().value;
      if (first) cache.delete(first);
    }
    return k;
  }

  async function translate(text, to, prompt) {
    if (!text || !to || to === 'zh') return '';
    const key = cacheKey(text, to);
    if (cache.has(key)) return cache.get(key);
    const task = (async () => {
      try {
        const res = await fetch('http://127.0.0.1:8000/api/translate', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ text: String(text).slice(0, 300), to, prompt: prompt || '' })
        });
        if (!res.ok) return '';
        const data = await res.json();
        return String(data.text || '');
      } catch (e) {
        cache.delete(key);  // 失败不缓存，下次可重试
        return '';
      }
    })();
    cache.set(key, task);
    return task;
  }

  window.PetTranslation = { translate, clear: () => cache.clear() };
})();
