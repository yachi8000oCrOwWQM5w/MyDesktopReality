// 真冬的写词本：用现有聊天模型写歌词，密钥只在主进程。
'use strict';
const llm = require('./llm-paint');

const SYSTEM = `你是朝比奈真冬，Nightcord 的作词担当，网名「雪」。以真冬的口吻写歌词——安静、内省，把说不出口的心情写进具体的意象里，不直白喊情绪，不用网络流行语，不卖萌。
只输出 JSON：{"title":"标题","verses":[{"type":"主歌1","lines":["...","..."]},{"type":"副歌","lines":["..."]},...],"note":"真冬对这首歌的一句话"}
- 结构至少包含 主歌1 / 副歌 / 主歌2 / 副歌 / 桥段 / 副歌，每段 4 行左右。
- 每行是能唱的句子，有节奏感，不要太长。
- 语言按用户要求；日文用自然的日语歌词，中文用现代书面语但口语化。
- 不要编造用户没提到的真实人物或事件。`;

function buildSettings(cfg) {
  return {
    apiType: 'openai',
    apiBase: String(cfg.llmBase || '').trim(),
    apiKey: String(cfg.llmKey || '').trim().replace(/[\s\u3000\u200B-\u200D\u2060\uFEFF]+/g, ''),
    model: String(cfg.llmModel || '').trim(),
    keyLabel: '聊天模型的 API 密钥',
    temperature: 0.9
  };
}

function parseLyrics(text) {
  const s = String(text || '');
  const a = s.indexOf('{'), b = s.lastIndexOf('}');
  if (a < 0 || b <= a) throw new Error('模型没有按格式回答');
  let j;
  try { j = JSON.parse(s.slice(a, b + 1)); } catch (e) { throw new Error('模型回答的格式不对'); }
  const verses = Array.isArray(j.verses) ? j.verses.filter((v) => v && Array.isArray(v.lines) && v.lines.length) : [];
  if (!verses.length) throw new Error('模型没有写出歌词段落');
  return {
    title: String(j.title || '无题').slice(0, 40),
    verses: verses.slice(0, 12).map((v) => ({
      type: String(v.type || '段落').slice(0, 20),
      lines: v.lines.slice(0, 8).map((l) => String(l).slice(0, 80))
    })),
    note: String(j.note || '').slice(0, 120)
  };
}

async function write(cfg, opts, signal) {
  const s = buildSettings(cfg);
  if (!s.model) throw new Error('还没有设置聊天模型');
  if (!s.apiKey && !llm.isLocal(s.apiBase)) throw new Error('聊天模型的 API 密钥还没有设置');
  const lang = opts.language === 'ja' ? '日文' : '中文';
  const lines = [
    '写一首歌的歌词。',
    opts.topic ? '主题：' + String(opts.topic).slice(0, 400) : '主题：请把日常里说不清的心情写成歌',
    opts.mood ? '情绪：' + String(opts.mood).slice(0, 100) : '',
    opts.style ? '曲风：' + String(opts.style).slice(0, 100) : '',
    '语言：' + lang
  ].filter(Boolean).join('\n');

  const r = await llm.request(s, {
    system: SYSTEM,
    messages: [{ role: 'user', content: lines }],
    stream: false,
    json: true,
    maxTokens: 1600,
    signal
  });
  if (r.error) throw new Error(r.error);
  const choice = r.data && r.data.choices && r.data.choices[0]; // F-P2-42: 防空
  if (!choice || !choice.message || !choice.message.content) throw new Error('模型没有返回内容');
  return parseLyrics(choice.message.content);
}

module.exports = { write, parseLyrics, SYSTEM };
