// Leo/need 合奏系统适配层：把原包 team 框架的依赖映射到当前桌宠。
// 单机桌宠没有"成员在线"概念，这里把四人视为始终在场。
'use strict';
const path = require('path');
const fs = require('fs');
const llm = require('./llm-paint');
const paintConfig = require('./paint-config');

const MEMBERS = [
  { id: 'ichika', name: '星乃一歌', part: '电吉他 · 主唱' },
  { id: 'saki',   name: '天马咲希', part: '电子琴' },
  { id: 'honami', name: '望月穗波', part: '架子鼓' },
  { id: 'shiho',  name: '日野森志步', part: '贝斯' }
];

// llm-paint.js 的 request 期待 {apiType, apiBase, apiKey, model, keyLabel}
function chatCfg(extra) {
  const dataRoot = global.__PET_DATA_ROOT || require('electron').app.getPath('userData');
  const s = paintConfig.build(dataRoot);
  // 合奏主唱要用 MiniMax 复刻音色：原先 settings() 不含这些字段，
  // band.js 的 voiceReady 恒为 false，「一歌唱歌」整条功能死掉。
  let ttsCfg = {};
  try { ttsCfg = JSON.parse(fs.readFileSync(path.join(dataRoot, 'config.json'), 'utf8')).tts || {}; } catch (e) {}
  return {
    apiType: 'openai',
    apiBase: s.apiBase,
    apiKey: s.apiKey,
    model: s.model,
    keyLabel: '聊天模型的 API 密钥',
    temperature: 0.9,
    ttsKey: String(ttsCfg.api_key || '').trim(),
    ttsVoiceId: String(ttsCfg.voice_id || ttsCfg.voiceId || '').trim(),
    ttsBase: String(ttsCfg.base_url || 'https://api.minimaxi.com').trim(),
    ttsModel: String(ttsCfg.model || 'speech-2.8-hd').trim(),
    ttsGroupId: String(ttsCfg.group_id || '').trim(),
    singGap: ttsCfg.sing_gap,
    ...(extra || {})
  };
}

// 模拟原包的 team 对象：每个成员 settings() 返回同一份聊天配置
function buildTeam(dataRoot) {
  global.__PET_DATA_ROOT = dataRoot;
  const vision = (() => {
    const s = paintConfig.build(dataRoot);
    return {
      apiType: 'openai',
      apiBase: s.visionBase,
      apiKey: s.visionKey,
      model: s.visionModel,
      keyLabel: '看图模型'
    };
  })();
  const team = {};
  for (const m of MEMBERS) {
    team[m.id] = {
      settings: () => chatCfg(),
      visionCfg: () => vision
    };
  }
  return team;
}

function buildShared(dataRoot) {
  return { get: () => chatCfg() };
}

function buildGroup(say) {
  return {
    // 原包让四个人在群里你一句我一句地聊；这里简化成让桌宠说一句
    workChat: async (context, ids, opts) => {
      if (!say) return { ok: false };
      const text = String((opts && opts.text) || context || '').slice(0, 120);
      if (text) say(text, '');
      return { ok: true };
    }
  };
}

module.exports = { MEMBERS, buildTeam, buildShared, buildGroup, chatCfg };
