/* 瑞希的视频工坊 UI */
(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const api = window.videoAPI;
  if (!api) { $('vz-msg').textContent = '视频接口不可用'; return; }

  let imageData = '';
  let jobId = '';
  let resultUrl = '';

  function updateCost() {
    const d = Number($('vz-duration').value) || 5;
    // F-P2-44: 接口只输出 768P，去掉 2K 的 1.6 倍虚高预估
    $('cost').textContent = '预计 ¥' + (d * DURATION_COST).toFixed(1);
  }
  const DURATION_COST = 0.6; // F-P2-44: 与 video-studio.js 保持一致
  $('vz-duration').onchange = updateCost;
  $('vz-res').onchange = updateCost;
  updateCost();

  $('vz-choose').onclick = async () => {
    const r = await api.chooseImage();
    if (!r || r.canceled) return;
    if (r.error) { $('vz-msg').textContent = r.error; return; }
    imageData = r.dataUrl;
    $('vz-pick').value = r.name;
    const img = $('preview');
    img.src = imageData;
    img.style.display = 'block';
    $('vz-msg').textContent = '';
  };

  const STAGES = {
    queued: '排队中…', running: '生成中…', succeeded: '完成', failed: '失败', cancelled: '已取消'
  };
  api.onProgress((p) => {
    if (p.id !== jobId) return;
    $('vz-stage').textContent = (STAGES[p.stage] || p.stage) + '（任务 ' + p.taskId + '）';
  });

  $('vz-go').onclick = async () => {
    if (!imageData) { $('vz-msg').textContent = '先选一张图片'; return; }
    jobId = 'v' + Date.now();
    const btn = $('vz-go');
    btn.disabled = true;
    $('vz-msg').textContent = '正在提交（这一步会开始计费）…';
    $('vz-stage').textContent = '';
    try {
      const r = await api.generate({
        jobId, image: imageData,
        prompt: $('vz-prompt').value.trim() || '让画面轻轻动起来',
        duration: Number($('vz-duration').value) || 5,
        resolution: $('vz-res').value
      });
      if (!r || r.error) { $('vz-msg').textContent = '失败：' + ((r && r.error) || '未知错误'); return; }
      resultUrl = r.url;
      const v = $('vz-video');
      v.src = resultUrl;
      v.style.display = 'block';
      $('vz-empty').style.display = 'none';
      $('vz-msg').textContent = '做好了。链接有时效，喜欢就保存下来。';
      $('vz-stage').textContent = '完成';
    } catch (e) {
      $('vz-msg').textContent = '失败：' + e.message;
    } finally { btn.disabled = false; }
  };

  $('vz-cancel').onclick = () => { if (jobId) { api.cancel(jobId); $('vz-msg').textContent = '已请求取消'; } };
  $('vz-save').onclick = async () => {
    if (!resultUrl) { $('vz-msg').textContent = '还没有视频'; return; }
    const r = await api.save({ url: resultUrl, name: '瑞希的视频' });
    if (r && r.ok) $('vz-msg').textContent = '已保存到：' + r.path;
    else if (r && r.error) $('vz-msg').textContent = '保存失败：' + r.error;
  };
})();
