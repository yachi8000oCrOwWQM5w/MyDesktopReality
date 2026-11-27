'use strict';
// 曲生图窗口的后台分析线程：耗时的音频特征计算放这里，不卡界面。
// paint-ui.js 之前 new Worker('paint-worker.js') 指向不存在的文件，导致曲生图必然失败。
importScripts('music-analysis.js');
self.onmessage = (e) => {
  const { id, samples, sampleRate } = e.data || {};
  try {
    const r = self.MusicAnalysis.analyzeAudio(samples, sampleRate, (p, stage) =>
      self.postMessage({ id, progress: p, stage })
    );
    self.postMessage({ id, result: r });
  } catch (err) {
    self.postMessage({ id, error: String((err && err.message) || err) });
  }
};
