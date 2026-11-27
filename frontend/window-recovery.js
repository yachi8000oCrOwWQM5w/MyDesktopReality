// 窗口异常恢复：页面崩溃/无响应/WebGL 丢失/显示器变化 → 自动重载并恢复位置。
// 参考原包 window-recovery.js，精简重写。
'use strict';

function windowRecovery(win, screenApi, options) {
  const { repairPosition, cancelDrag, log, restoreTop } = options;
  let disposed = false;
  let reloading = false;
  let contextLost = false;
  let pending = null;
  let contextTimer = null;
  let displayTimer = null;
  let hangTimer = null;
  let reloadGuard = null;  // reload 卡死兜底：隐藏窗口时 did-finish-load 可能不触发
  const listeners = [];

  function on(target, name, fn) {
    target.on(name, fn);
    listeners.push([target, name, fn]);
  }

  function alive() {
    return !disposed && win && !win.isDestroyed();
  }

  function reload(reason, force) {
    // contextLost 时正常重载会被拦下；强制恢复路径（菜单/超时兜底）需要绕过该守卫，
    // 否则 WebGL 丢失后再也重载不了，窗口永久冻结。
    if (!alive() || reloading || (contextLost && !force)) return;
    log && log('重载：' + reason);
    reloading = true;
    cancelDrag && cancelDrag();
    // 隐藏窗口 reload 时 did-finish-load 可能不触发 → reloading 永久卡 true，
    // 之后所有恢复都被拦掉。所以：① 先显示窗口；② 加 5s 超时兜底复位。
    try { if (!win.isVisible()) win.showInactive(); } catch (e) {}
    clearTimeout(reloadGuard);
    reloadGuard = setTimeout(() => {
      if (!reloading) return;
      log && log('重载超时，复位守卫：' + reason);
      reloading = false;
    }, 5000);
    try {
      win.webContents.reload();
    } catch (error) {
      log && log('重载失败：' + error.message);
      reloading = false;
      clearTimeout(reloadGuard);
    }
  }

  function schedule(reason, delay) {
    if (!alive()) return;
    log && log(reason);
    clearTimeout(pending);
    pending = setTimeout(() => {
      pending = null;
      reload(reason);
    }, delay === undefined ? 1000 : delay);
  }

  on(win, 'blur', () => cancelDrag && cancelDrag());

  on(win.webContents, 'render-process-gone', (event, details) => {
    schedule('渲染进程退出：' + details.reason, 1500);
  });

  on(win.webContents, 'unresponsive', () => {
    log && log('页面无响应');
    if (hangTimer) return;
    hangTimer = setTimeout(() => {
      hangTimer = null;
      schedule('页面持续无响应', 0);
    }, 10000);
  });

  on(win.webContents, 'responsive', () => {
    clearTimeout(hangTimer);
    hangTimer = null;
  });

  on(win.webContents, 'did-start-loading', () => {
    clearTimeout(contextTimer);
    contextTimer = null;
    contextLost = false;
    clearTimeout(hangTimer);
    hangTimer = null;
  });

  on(win.webContents, 'did-finish-load', () => {
    reloading = false;
    clearTimeout(reloadGuard);
    // 恢复显示后确保窗口可见（隐藏时加载完成也可能仍是隐藏态）
    try { if (!win.isVisible()) win.showInactive(); } catch (e) {}
    repairPosition && repairPosition();
  });

  on(win.webContents, 'did-fail-load', () => {
    reloading = false;
    clearTimeout(reloadGuard);
    log && log('页面加载失败');
  });

  for (const name of ['display-added', 'display-removed', 'display-metrics-changed']) {
    on(screenApi, name, () => {
      clearTimeout(displayTimer);
      displayTimer = setTimeout(() => {
        displayTimer = null;
        if (!alive()) return;
        cancelDrag && cancelDrag();
        repairPosition && repairPosition();
        // 截图工具（微信/QQ截图等）会临时改窗口 Z 序/置顶状态，截图结束后
        // 桌宠不再置顶→被其它窗口盖住，看起来「消失」但语音照常播放。
        // 这里重新应用置顶，恢复她浮在最前的状态。
        try { restoreTop && restoreTop(); } catch (e) {}
        log && log('显示模式变化');
      }, 350);
    });
  }

  on(win, 'closed', () => dispose());

  function dispose() {
    disposed = true;
    clearTimeout(pending);
    clearTimeout(contextTimer);
    clearTimeout(displayTimer);
    clearTimeout(hangTimer);
    for (const [target, name, fn] of listeners) {
      try { target.removeListener(name, fn); } catch (error) {}
    }
    listeners.length = 0;
  }

  return {
    dispose,
    reload,
    webglLost() {
      if (!alive() || contextLost) return;
      contextLost = true;
      log && log('WebGL 上下文丢失');
      // QQ/微信录屏、直播推流会短暂抢占 GPU 导致 context lost，通常几秒内会自动恢复。
      // 原来 1.5s 就强制 reload：那时 GPU 还被占用，重建出来的页面照样初始化失败 →
      // 窗口变透明"消失"。改成轮询等待，等 WebGL 真的可用了再重建。
      const start = Date.now();
      const waitForGpu = () => {
        if (!alive() || !contextLost) return;
        // 渲染层在 webglRestored 时会 IPC 通知；这里只做超时兜底：
        // 8 秒内没收到 restored 才重建（给录屏足够的 GPU 恢复时间）
        if (Date.now() - start > 8000) {
          log && log('WebGL 长时间未恢复（强制重建）');
          contextLost = false;
          reload('WebGL 未恢复（强制重建）', true);
          return;
        }
        contextTimer = setTimeout(waitForGpu, 1000);
      };
      contextTimer = setTimeout(waitForGpu, 1000);
    },
    webglRestored() {
      clearTimeout(contextTimer);
      contextTimer = null;
      if (contextLost) {
        contextLost = false;
        log && log('WebGL 恢复');
        // 上下文恢复后，Pixi 的纹理/模型未必还在——强制重载一次确保 Live2D 重新上传 GPU 资源
        reload('WebGL 恢复后重建', true);
      }
    }
  };
}

module.exports = { windowRecovery };
