'use strict';
// 页面脚本示例：在桌宠窗口左下角放一个小按钮，点了跟主脚本通信
(function () {
  const btn = document.createElement('button');
  btn.textContent = 'ping';
  btn.style.cssText = 'position:absolute;left:8px;bottom:8px;pointer-events:auto;z-index:999;font-size:11px;padding:2px 8px;border-radius:5px;border:1px solid #d8ced2;background:#faf7f4;color:#934657';
  btn.onclick = () => pet.send({ type: 'ping' });
  pet.mount(btn, { clickable: true });
  pet.onMessage((data) => {
    if (data && data.type === 'pong') btn.title = '主脚本回应：' + data.at;
  });
  pet.onUnload(() => pet.unmount(btn));
})();
