// 画室配置适配：把当前桌宠的 config.json 映射成 paint.js 需要的 settings 结构。
// 密钥只在主进程内流转，绝不发给渲染页、不写日志。
'use strict';
const fs = require('fs');
const path = require('path');

const DEFAULT_BASE = 'https://api.siliconflow.cn/v1';

// 画画相关字段的默认值；用户可在设置窗口里覆盖（写到 config.json 顶层）
const DEFAULTS = {
  paintBase: DEFAULT_BASE,
  paintKey: '',                              // 空 = 复用现有硅基流动密钥
  paintModel: 'Kwai-Kolors/Kolors',          // 免费，日常插画
  paintEditModel: 'Qwen/Qwen-Image-Edit-2509',
  paintPromptModel: '',                      // 空 = 用当前聊天模型
  paintAudioModel: '',                       // 曲生图"让模型听一段"用，空 = 只本地分析
  paintSteps: 20,
  paintGuidance: 7.5,
  paintNegative: '',
  paintTimeout: 180
};

function cleanKey(k) {
  return String(k || '').replace(/[\s\u3000\u200B-\u200D\u2060\uFEFF]+/g, '');
}

// 读取原始配置：解析失败必须让调用方知道，绝不能静默返回 {}。
// 否则 update() 会用空对象写回，把整份 config.json（含所有 API 密钥、人设、记忆设置）抹掉。
function readRaw(dataRoot) {
  const file = path.join(dataRoot, 'config.json');
  const d = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!d || typeof d !== 'object' || Array.isArray(d)) {
    throw new Error('config.json 内容不是对象');
  }
  return d;
}

// 后端聊天按 active_profile 取模型；创作工具也要跟着当前档位，否则会停留在旧的顶层 llm 值。
// 这里复刻 backend/providers.py::get(cfg,'llm') 的合并规则（档位 llm 覆盖顶层同名 key）。
function activeLlm(raw) {
  const name = String(raw.active_profile || 'campus');
  const profiles = raw.profiles || {};
  const entry = profiles[name] || {};
  const top = raw.llm || {};
  const selected = entry.llm;
  if (!selected || typeof selected !== 'object') return { ...top };
  return { ...top, ...selected };
}

// 合成 paint.js 期待的 settings 对象
function build(dataRoot) {
  let raw;
  try {
    raw = readRaw(dataRoot);
  } catch (e) {
    // 只是读取展示：读失败时回退默认，绝不能因此触发任何写回
    raw = {};
  }
  const llm = activeLlm(raw);
  const vision = raw.vision || {};
  const asr = raw.asr || {};
  const emb = raw.embedding || {};
  const tts = raw.tts || {};
  const out = {};

  // 画画自己的字段（默认值 + 用户覆盖）
  for (const k of Object.keys(DEFAULTS)) out[k] = raw[k] !== undefined ? raw[k] : DEFAULTS[k];

  // 地址：画画有自己的 base 就用，否则默认硅基流动
  out.paintBase = String(out.paintBase || DEFAULT_BASE).trim();
  // 密钥优先级：画画专用 > 看图 > 语音识别 > 语音合成（都是硅基流动同一把）
  out.paintKey = cleanKey(out.paintKey || vision.api_key || asr.api_key || tts.api_key || '');

  // 看图（图生图用）
  out.visionBase = String(vision.base_url || DEFAULT_BASE).trim();
  out.visionKey = cleanKey(vision.api_key || asr.api_key || '');
  out.visionModel = String(vision.model || '').trim();
  out.visionType = 'openai';
  // 其它可能被借用的 key
  out.asrKey = cleanKey(asr.api_key);
  out.embKey = cleanKey(emb.api_key);

  // 提示词模型：画画专用 > 当前聊天模型
  const promptModel = String(out.paintPromptModel || '').trim();
  out.apiType = 'openai';
  out.apiBase = String(llm.base_url || '').trim();
  out.apiKey = cleanKey(llm.api_key);
  out.model = promptModel || String(llm.model || '').trim();
  // 提示词润色用聊天模型时，apiBase/apiKey 也跟着走聊天模型的
  // 但如果用户单独指定了提示词模型名，仍用当前聊天模型的地址和密钥（都在同一平台）
  return out;
}

// 允许画室窗口改画画配置：只写白名单字段，不碰密钥以外的现有结构
function update(dataRoot, patch) {
  const file = path.join(dataRoot, 'config.json');
  // 读取失败立即中止，绝不拿着空对象往下写——那是丢密钥的根因
  let raw;
  try {
    raw = readRaw(dataRoot);
  } catch (e) {
    return { ok: false, error: '配置读取失败，已中止保存以免覆盖：' + e.message };
  }
  const keys = Object.keys(DEFAULTS);
  for (const k of keys) {
    if (patch && patch[k] !== undefined) raw[k] = patch[k];
  }
  try {
    // 保存前轮转备份（只保留一份），失败不影响主流程
    try { fs.copyFileSync(file, file + '.bak'); } catch (e) {}
    // 原子写：写临时文件再 rename，避免进程被杀留下半截 JSON
    const tmp = file + '.tmp-' + process.pid;
    fs.writeFileSync(tmp, JSON.stringify(raw, null, 2), 'utf8');
    fs.renameSync(tmp, file);
    return { ok: true };
  } catch (e) {
    return { ok: false, error: '保存配置失败：' + e.message };
  }
}

module.exports = { build, update, readRaw, DEFAULTS };
