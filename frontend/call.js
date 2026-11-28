// 语音通话：说话检测 → 识别 → 回复 → 语音。
// 机制照原包完整实现：20ms 分帧、环境噪声自适应、静音断句、pre-roll、半双工、打断、轮次编号。
'use strict';

const Call = {
  active: false,
  callId: Date.now() % 1e9,
  turnId: 0,
  state: 'idle',
  muted: false,
  startedAt: 0,
  stream: null, ctx: null, node: null, srcNode: null,
  floor: 0.004, calib: 0, capturing: false, ptt: false,
  frames: [], pre: [], voiced: 0, silent: 0, startFrames: 0,
  cooldownUntil: 0,
  echo: null, bargeFrames: 0, bargeWin: [], bargeArmAt: 0,
  // 清理说明（2026-11-28）：carry / lastAsk 已删除——
  // carry 恒为 null（"拼接上一段"逻辑从未被赋值），lastAsk 只写不读。
  waitingFile: false, fileIntentAt: 0, fileTimer: null, fileAbort: null, // F-P2-27
  timers: []
};

const FRAME_MS = 20;
const LEVELS = {
  low: { ratio: 4.0, min: 0.020 },
  normal: { ratio: 3.0, min: 0.012 },
  high: { ratio: 2.2, min: 0.007 }
};
const MIN_SPEECH_MS = 350;
const PRE_ROLL = 15;
const START_FRAMES = 4;
const AFTER_REPLY_MS = 500;
const BARGE_WINDOW = 20;
const BARGE_FRAMES = 12;

const STATE_TEXT = {
  idle: '', starting: '正在打开麦克风…', listening: '正在聆听', capturing: '在听你说…',
  recognizing: '识别中…', thinking: '思考中…', replying: '正在回复', muted: '麦克风已静音', error: '出错了，点这里重试'
};

const panel = document.getElementById('call');
const stateLabel = document.getElementById('callState');
const timeLabel = document.getElementById('callTime');
const dot = document.getElementById('callDot');
const pttButton = document.getElementById('callPtt');

function setState(state, detail) {
  Call.state = state;
  panel.dataset.state = state;
  stateLabel.textContent = detail || STATE_TEXT[state] || '';
  const stopButton = document.getElementById('callStop');
  if (stopButton) stopButton.disabled = !(state === 'thinking' || state === 'replying');
}

function showUserText(text, cls) {
  const el = document.getElementById('callUser');
  if (!el) return;
  el.textContent = text ? '你：' + text : '';
  el.className = cls || '';
}

function tickTimer() {
  if (!Call.active) return;
  const seconds = Math.floor((Date.now() - Call.startedAt) / 1000);
  timeLabel.textContent = String(Math.floor(seconds / 60)).padStart(2, '0') + ':' + String(seconds % 60).padStart(2, '0');
}

function callKey() {
  return Call.callId + ':' + Call.turnId;
}

function currentCall(myCall, attempt) {
  return Call.active && myCall === Call.callId && attempt === Call.micAttempt;
}

function closeMic() {
  Call.micAttempt = (Call.micAttempt || 0) + 1;
  if (Call.micTimer) { clearInterval(Call.micTimer); Call.micTimer = null; }
  try { if (Call.node) { Call.node.port.onmessage = null; Call.node.disconnect(); } } catch (e) {}
  try { if (Call.srcNode) Call.srcNode.disconnect(); } catch (e) {}
  try { if (Call.stream) Call.stream.getTracks().forEach((t) => { t.onended = null; t.stop(); }); } catch (e) {}
  try { if (Call.ctx && Call.ctx.state !== 'closed') { const p = Call.ctx.close(); if (p && p.catch) p.catch(() => {}); } } catch (e) {}
  Call.node = Call.srcNode = Call.ctx = null;
  Call.lastStream = Call.stream;
  Call.stream = null;
  resetVad();
}

async function openMic() {
  closeMic();
  const myCall = Call.callId;
  const attempt = Call.micAttempt;
  let stream = null, ctx = null, node = null, srcNode = null;

  const dispose = () => {
    try { if (node) { node.port.onmessage = null; node.disconnect(); } } catch (e) {}
    try { if (srcNode) srcNode.disconnect(); } catch (e) {}
    try { if (stream) stream.getTracks().forEach((t) => { t.onended = null; t.stop(); }); } catch (e) {}
    try { if (ctx && ctx.state !== 'closed') { const p = ctx.close(); if (p && p.catch) p.catch(() => {}); } } catch (e) {}
    if (Call.stream === stream) Call.stream = null;
    if (Call.ctx === ctx) Call.ctx = null;
    if (Call.node === node) Call.node = null;
    if (Call.srcNode === srcNode) Call.srcNode = null;
  };

  setState('starting');
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true }
    });
    if (!currentCall(myCall, attempt)) { dispose(); return; }
    Call.stream = stream;
    stream.getAudioTracks().forEach((t) => {
      t.onended = () => {
        if (currentCall(myCall, attempt)) {
          Call.micBroken = true;   // M-10: 只有真正断流才允许点状态条重开麦克风
          setState('error', '麦克风断开了，点这里重试');
          closeMic();
        }
      };
    });

    ctx = new AudioContext({ sampleRate: 16000 });
    Call.ctx = ctx;
    if (ctx.state !== 'running') await ctx.resume();
    if (!currentCall(myCall, attempt)) { dispose(); return; }
    await ctx.audioWorklet.addModule('vad-worklet.js');
    if (!currentCall(myCall, attempt)) { dispose(); return; }

    srcNode = ctx.createMediaStreamSource(stream);
    node = new AudioWorkletNode(ctx, 'frame-tap');
    node.port.onmessage = (event) => {
      if (currentCall(myCall, attempt)) onFrame(event.data);
    };
    srcNode.connect(node);
    Call.srcNode = srcNode;
    Call.node = node;

    resetVad();
    Call.calib = 15;
    Call.levels = { max: 0, frames: 0, quietSince: Date.now() };
    Call.micBroken = false;   // M-10: 麦克风恢复健康
    setState('listening');
    Call.micTimer = setInterval(() => {
      if (currentCall(myCall, attempt)) checkMicLevel();
    }, 3000);
    Call.timers.push(Call.micTimer);
  } catch (error) {
    const valid = currentCall(myCall, attempt);
    dispose();
    if (!valid) return;
    const message = error && error.name === 'NotAllowedError'
      ? '没有麦克风权限（Windows 设置 → 隐私 → 麦克风）'
      : error && error.name === 'NotFoundError' ? '没找到麦克风' : '麦克风打不开：' + (error && error.message);
    setState('error', message + '，点这里重试');
    resetVad();
  }
}

function resetVad() {
  Call.bargeFrames = 0; Call.bargeWin = [];
  Call.capturing = false; Call.frames = []; Call.pre = [];
  Call.voiced = 0; Call.silent = 0; Call.startFrames = 0;
}

function rmsOf(frame) {
  let sum = 0;
  for (let i = 0; i < frame.length; i++) sum += frame[i] * frame[i];
  return Math.sqrt(sum / frame.length);
}

function updateFloor(rms, k) {
  const rate = k === undefined ? 0.05 : k;
  Call.floor = Math.max(0.002, Math.min(0.05, Call.floor * (1 - rate) + rms * rate));
}

function checkMicLevel() {
  if (!Call.active || !Call.levels) return;
  const levels = Call.levels;
  if (levels.frames === 0) {
    if (Call.state === 'listening' && !/收不到/.test(stateLabel.textContent)) {
      setState('listening', '收不到麦克风数据，试试挂断重拨');
    }
  } else if (levels.max < 0.002 && !Call.muted) {
    if (Date.now() - levels.quietSince > 6000 && Call.state === 'listening' && !/听不到/.test(stateLabel.textContent)) {
      setState('listening', '听不到声音：检查麦克风有没有选对、Windows 麦克风权限');
    }
  } else {
    levels.quietSince = Date.now();
    if (Call.state === 'listening' && /听不到|收不到/.test(stateLabel.textContent)) setState('listening');
  }
  levels.max = 0;
  levels.frames = 0;
}

function onFrame(frame) {
  if (!Call.active) return;
  const rms = rmsOf(frame);
  if (Call.levels) {
    Call.levels.frames++;
    if (rms > Call.levels.max) Call.levels.max = rms;
  }
  dot.style.setProperty('--lv', Math.min(1, rms * 25).toFixed(2));
  if (Call.muted) return;

  if (window.PetBargeIn && (Call.state === 'replying' || Call.state === 'thinking')) {
    bargeCheck(rms);
    return;
  }

  const open = (Call.state === 'listening' || Call.state === 'capturing') && Date.now() >= Call.cooldownUntil;
  if (!open) return;

  if (Call.calib > 0) {
    Call.calib--;
    updateFloor(rms, 0.3);
    return;
  }

  const level = LEVELS.normal;
  const startThreshold = Math.max(level.min, Call.floor * level.ratio);
  const keepThreshold = Math.max(level.min * 0.6, Call.floor * level.ratio * 0.55);

  if (Call.ptt) {
    Call.frames.push(frame);
    if (rms > keepThreshold) Call.voiced++;
    return;
  }

  if (!Call.capturing) {
    Call.pre.push(frame);
    if (Call.pre.length > PRE_ROLL) Call.pre.shift();
    if (rms > startThreshold) {
      if (++Call.startFrames >= START_FRAMES) {
        Call.capturing = true;
        Call.frames = Call.pre.slice();
        Call.pre = [];
        Call.voiced = Call.startFrames;
        Call.silent = 0;
        setState('capturing');
      }
    } else {
      Call.startFrames = 0;
      updateFloor(rms);
    }
    return;
  }

  Call.frames.push(frame);
  if (rms > keepThreshold) {
    Call.voiced++;
    Call.silent = 0;
  } else {
    Call.silent++;
  }
  const silenceMs = Call.silent * FRAME_MS;
  const totalMs = Call.frames.length * FRAME_MS;
  if (silenceMs >= 900 || totalMs >= 15000) finishCapture();
}

function bargeCheck(rms) {
  if (Call.echo === null) Call.echo = Call.floor;
  if (performance.now() < Call.bargeArmAt) {
    Call.echo = Math.max(Call.echo, Call.echo * 0.85 + rms * 0.15);
    Call.bargeWin = [];
    return;
  }
  const level = LEVELS.normal;
  const threshold = Math.max(level.min * 2.5, Call.floor * level.ratio * 1.5, Call.echo * 3.5);
  Call.bargeWin.push(rms > threshold);
  if (Call.bargeWin.length > BARGE_WINDOW) Call.bargeWin.shift();
  Call.bargeFrames = Call.bargeWin.filter(Boolean).length;

  if (rms > threshold && Call.bargeFrames >= BARGE_FRAMES) {
    Call.stopReply && Call.stopReply();
    Call.bargeFrames = 0;
    Call.bargeWin = [];
    Call.echo = null;
    Call.capturing = true;
    Call.frames = Call.pre.slice();
    Call.voiced = BARGE_FRAMES;
    Call.silent = 0;
    Call.cooldownUntil = 0;
    setState('capturing', '在听你说…（打断了她）');
  } else if (rms <= threshold) {
    Call.echo = Call.echo * 0.97 + rms * 0.03;
  }
}

function finishCapture() {
  const voicedMs = Call.voiced * FRAME_MS;
  const frames = Call.frames;
  resetVad();
  if (voicedMs < MIN_SPEECH_MS) {
    setState('listening');
    return;
  }
  submitAudio(frames);
}

function toWav(frames) {
  const count = frames.reduce((sum, frame) => sum + frame.length, 0);
  const buffer = new ArrayBuffer(44 + count * 2);
  const view = new DataView(buffer);
  const writeText = (offset, text) => {
    for (let i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i));
  };
  writeText(0, 'RIFF');
  view.setUint32(4, 36 + count * 2, true);
  writeText(8, 'WAVE');
  writeText(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, 16000, true);
  view.setUint32(28, 32000, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeText(36, 'data');
  view.setUint32(40, count * 2, true);
  let offset = 44;
  for (const frame of frames) {
    for (let i = 0; i < frame.length; i++, offset += 2) {
      view.setInt16(offset, Math.max(-1, Math.min(1, frame[i])) * 0x7fff, true);
    }
  }
  return buffer;
}

async function submitAudio(frames) {
  const myTurn = ++Call.turnId;
  const myCall = Call.callId;
  const key = callKey();
  const stale = () => !Call.active || myTurn !== Call.turnId || myCall !== Call.callId;

  setState('recognizing');
  const wav = toWav(frames);
  const blob = new Blob([wav], { type: 'audio/wav' });

  try {
    const form = new FormData();
    form.append('file', blob, 'input.wav');
    const response = await fetch(API_BASE + '/api/transcribe', { method: 'POST', body: form });
    const data = await response.json();
    if (stale()) return;
    if (!response.ok) {
      setState('listening', '识别失败：' + (data.detail || data.error || 'HTTP ' + response.status));
      return;
    }
    if (!data.text) {
      setState('listening', '没听清，再说一次？');
      return;
    }

    const text = data.text;
    showUserText(text.replace('\n', ' '));

    // 意图：用户说要拖文件/给你看 → 进入等待文件状态，不调 LLM 追问
    if (wantsFile(text)) {
      enterWaitingFile(myTurn, stale);
      return;
    }
    await runTurn(text, myTurn, stale);
  } catch (error) {
    if (!stale()) setState('error', error.message);
  }
}

function wantsFile(text) {
  const t = String(text || '');
  return /拖|拽|发给你|给你看|给你一个|递给|传给你|看这个文件|看看这个|这个文件/.test(t)
    && /文件|文档|资料|报告|这个/.test(t);
}

function enterWaitingFile(myTurn, stale) {
  Call.waitingFile = true;
  Call.fileIntentAt = Date.now();
  clearTimeout(Call.fileTimer);
  Call.fileTimer = setTimeout(() => {
    if (!Call.waitingFile) return;
    Call.waitingFile = false;
    if (!stale()) setState(Call.muted ? 'muted' : 'listening', '没等到文件，继续聊吧');
  }, 45000);
  // 让她回一句"好，拖过来吧"，走正常 TTS
  const line = '好，你拖过来吧，我看看。';
  const jaLine = 'いいよ、こっちに投げて。見てみるね。';
  window.__petSay && window.__petSay(line, 6000, jaLine, !!(jaLine && window.__petSpeakAudio));
  setState('replying');
  Call.bargeArmAt = performance.now() + 700;
  if (jaLine && window.__petSpeakAudio) {
    window.__petSpeakAudio(jaLine).catch(() => {});
  }
  setTimeout(() => {
    if (!Call.waitingFile || stale()) return;
    setState('listening', '把文件拖给我吧');
  }, 3000);
}

async function runTurn(text, myTurn, stale) {
  setState('thinking');
  // 思考阶段反馈：超过 12 秒提示，超过 35 秒自动放弃，不让"思考中"干等两分钟
  const slowTimer = setTimeout(() => {
    if (!stale() && Call.state === 'thinking') setState('thinking', '想得有点久，再等一下…');
  }, 12000);
  const abortCtl = new AbortController();
  const giveUpTimer = setTimeout(() => abortCtl.abort(), 35000);
  try {
    const response = await fetch(API_BASE + '/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: text, want_look: false, screen_desc: '', fast: true }),
      signal: abortCtl.signal
    });
    const data = await response.json();
    if (stale()) return;
    if (!response.ok) {
      setState('error', data.detail || data.error || ('HTTP ' + response.status));
      return;
    }
    const japanese = data.ja || '';
    window.__petSay && window.__petSay(data.reply, 8000, japanese, !!(japanese && window.__petSpeakAudio));
    window.__petReact && window.__petReact(data.mood || 'happy');
    setState('replying');
    Call.bargeArmAt = performance.now() + 700;

    if (japanese && window.__petSpeakAudio) {
      try {
        await window.__petSpeakAudio(japanese);
      } catch (error) {
        if (!stale()) setState('error', '语音播放失败：' + (error && error.message ? error.message : String(error)).slice(0, 60));
        if (!stale()) return;
      }
    } else if (!japanese) {
      // M-10: 没有日语只是跳过语音，麦克风一切正常——不再进 error 态，
      // 否则点状态条会无谓地重开麦克风（重新授权/短暂中断）
      if (!stale()) setState('listening', '这句没生成日语，跳过语音');
    }
    if (stale()) return;
    Call.cooldownUntil = Date.now() + AFTER_REPLY_MS;
    setState(Call.muted ? 'muted' : 'listening');
  } catch (error) {
    if (!stale()) setState('error', error.name === 'AbortError' ? '想太久了，先跳过这句' : error.message);
  } finally {
    clearTimeout(slowTimer);
    clearTimeout(giveUpTimer);
  }
}

Call.pttDown = function () {
  if (!Call.active || Call.muted || !Call.ctx) return;
  Call.stopReply && Call.stopReply();
  resetVad();
  Call.ptt = true;
  Call.capturing = true;
  setState('capturing', '按住说话中…');
};

Call.pttUp = function () {
  if (!Call.ptt) return;
  Call.ptt = false;
  const frames = Call.frames;
  const voicedMs = Call.voiced * FRAME_MS;
  resetVad();
  if (frames.length * FRAME_MS < 300 || voicedMs < 150) {
    setState('listening');
    return;
  }
  submitAudio(frames);
};

Call.start = async function () {
  if (Call.active) return;
  Call.active = true;
  Call.echo = null;
  Call.callId++;
  Call.turnId++;
  Call.muted = false;
  Call.cooldownUntil = 0; // F-P2-28: 新一通开始重置冷却，否则开头约 0.5 秒不拾音
  Call.startedAt = Date.now();
  panel.classList.add('show');
  const chatButton = document.getElementById('chatBtn');
  if (chatButton) chatButton.classList.remove('show');
  const callButton = document.getElementById('callBtn');
  if (callButton) callButton.classList.remove('show');
  setState('starting');
  tickTimer();
  Call.timers.push(setInterval(tickTimer, 1000));
  await openMic();
};

Call.end = function () {
  if (!Call.active) return;
  Call.callId++;
  Call.active = false;
  Call.waitingFile = false;
  clearTimeout(Call.fileTimer);
  if (Call.fileAbort) { Call.fileAbort.abort(); Call.fileAbort = null; } // F-P2-27: 结束通话时中断在途文件请求
  if (window.__petStopVoice) window.__petStopVoice();
  closeMic();
  Call.timers.forEach((timer) => clearInterval(timer));
  Call.timers = [];
  panel.classList.remove('show');
  setState('idle');
};

// 通话中拖进文件：直接读、让 LLM 评价、语音反馈；不走聊天框确认。
Call.handleFileInCall = async function (fileData) {
  if (!Call.active || !Call.waitingFile) return false;
  Call.waitingFile = false;
  clearTimeout(Call.fileTimer);
  const myTurn = ++Call.turnId;
  const myCall = Call.callId;
  const stale = () => !Call.active || myTurn !== Call.turnId || myCall !== Call.callId;
  setState('thinking');
  showUserText('（递过来一份文件：' + fileData.name + '）');
  // F-P2-27: 复用 runTurn 的 AbortController + 35s 超时，挂到 Call.fileAbort 供 Call.end 中断
  const abortCtl = new AbortController();
  Call.fileAbort = abortCtl;
  const slowTimer = setTimeout(() => {
    if (!stale() && Call.state === 'thinking') setState('thinking', '读得有点久，再等一下…');
  }, 12000);
  const giveUpTimer = setTimeout(() => abortCtl.abort(), 35000);
  try {
    const read = await fetch(API_BASE + '/api/read-file', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: fileData.path }),
      signal: abortCtl.signal
    });
    const info = await read.json();
    if (!read.ok) throw new Error(info.error || '读不了这个文件');
    const prompt = '【你刚收到一份用户递来的文件：' + info.name + '】\n' + info.text + '\n【请像刚拿到文件那样，简短说说你的第一反应和想法，用你平时说话的方式。】';
    const response = await fetch(API_BASE + '/api/chat', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: prompt, want_look: false, screen_desc: '' }),
      signal: abortCtl.signal // F-P2-27
    });
    const data = await response.json();
    if (stale()) return true;
    if (!response.ok) throw new Error(data.detail || data.error || '聊失败');
    const ja = data.ja || '';
    window.__petSay && window.__petSay(data.reply, 8000, ja, !!(ja && window.__petSpeakAudio));
    window.__petReact && window.__petReact(data.mood || 'happy');
    setState('replying');
    Call.bargeArmAt = performance.now() + 700;
    if (ja && window.__petSpeakAudio) {
      try { await window.__petSpeakAudio(ja); } catch (error) { if (!stale()) return true; }
    }
    if (stale()) return true;
    // 记住内容供以后问
    fetch(API_BASE + '/api/memory/remember', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ key: 'file:' + info.name, value: info.text.slice(0, 4000) })
    }).catch(() => {});
    Call.cooldownUntil = Date.now() + AFTER_REPLY_MS;
    setState(Call.muted ? 'muted' : 'listening');
  } catch (error) {
    if (!stale()) setState(Call.muted ? 'muted' : 'listening', '文件没读成：' + (error.name === 'AbortError' ? '处理超时或已结束通话' : error.message));
  } finally {
    clearTimeout(slowTimer);
    clearTimeout(giveUpTimer);
    if (Call.fileAbort === abortCtl) Call.fileAbort = null;
  }
  return true;
};

Call.toggleMute = function () {
  if (!Call.active) return;
  Call.muted = !Call.muted;
  if (Call.stream) Call.stream.getAudioTracks().forEach((track) => { track.enabled = !Call.muted; });
  if (Call.muted) {
    resetVad();
    if (Call.state === 'listening' || Call.state === 'capturing') setState('muted');
  } else if (Call.state === 'muted') {
    setState('listening');
  }
};

Call.stopReply = function () {
  Call.turnId++;
  if (window.__petStopVoice) window.__petStopVoice();
  resetVad(); // F-P2-26: 打断时清掉 VAD 状态与 capturing/frames，避免残留帧拼进下一段
  setState('listening');
};

window.PetCall = Call;

pttButton.addEventListener('mousedown', (event) => {
  event.preventDefault();
  Call.pttDown();
});
pttButton.addEventListener('mouseup', () => Call.pttUp());
pttButton.addEventListener('mouseleave', () => { if (Call.ptt) Call.pttUp(); });
document.getElementById('callEnd').addEventListener('click', Call.end);
stateLabel.addEventListener('click', () => {
  // M-10: 仅在麦克风真正断开（track.onended）时点击重开；
  // 其它 error（HTTP/超时/TTS）只是重置回监听，不动麦克风
  if (Call.state === 'error') {
    if (Call.micBroken) openMic();
    else { resetVad(); setState(Call.muted ? 'muted' : 'listening'); }
  }
});
