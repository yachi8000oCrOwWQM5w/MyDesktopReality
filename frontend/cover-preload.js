'use strict';
/* 翻唱窗口 preload：把 UI 的调用契约适配到主进程 IPC */
const { contextBridge, ipcRenderer } = require('electron');
const invoke = (name, data) => ipcRenderer.invoke('cover-' + name, data);

// Float32Array → base64 WAV（16bit PCM），供主进程写盘
function f32ToWavBase64(arr) {
  if (!arr || !arr.length) return '';
  const n = arr.length, buf = new ArrayBuffer(44 + n * 2), dv = new DataView(buf);
  const put = (o, s) => { for (let i = 0; i < s.length; i++) dv.setUint8(o + i, s.charCodeAt(i)); };
  put(0, 'RIFF'); dv.setUint32(4, 36 + n * 2, true); put(8, 'WAVE'); put(12, 'fmt ');
  dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, 1, true);
  dv.setUint32(24, 44100, true); dv.setUint32(28, 88200, true); dv.setUint16(32, 2, true);
  dv.setUint16(34, 16, true); put(36, 'data'); dv.setUint32(40, n * 2, true);
  for (let i = 0; i < n; i++) dv.setInt16(44 + i * 2, Math.max(-1, Math.min(1, arr[i])) * 32767, true);
  const u = new Uint8Array(buf); let s = '';
  for (let i = 0; i < u.length; i += 8192) s += String.fromCharCode.apply(null, u.subarray(i, i + 8192));
  return btoa(s);
}

contextBridge.exposeInMainWorld('coverAPI', {
  config: () => invoke('config'),
  separate: (data) => invoke('separate', data),
  // UI 传 chunks 数组 → 转成 base64 数组
  asr: (chunks) => invoke('asr', { chunks: (chunks || []).map((c) =>
    (c instanceof Float32Array) ? f32ToWavBase64(c) : String(c || '')) }),
  // UI 传 (lines, lang) → 转成对象
  kana: (lines, lang) => invoke('kana', { lines, lang }),
  tts: (data) => invoke('tts', data),
  // UI 传 {name, data: Float32Array} → 转成 base64 wav
  save: (d) => invoke('save', { name: d.name, data: f32ToWavBase64(d.data) }),
  cancel: () => invoke('cancel'),
  done: () => {},
  openSettings: () => invoke('open-settings'),
  onProgress: (fn) => ipcRenderer.on('cover-progress', (_e, v) => fn(v))
});
