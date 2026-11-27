'use strict';
// 工具箱示例：聊天指令、菜单开关、数据保存、IPC 面板
exports.activate = (api) => {
  // 聊天指令：在发给大模型之前拦截
  api.events.on('chat:before', (e) => {
    const t = String(e.text || '').trim();
    if (t === '/时间') {
      e.cancel = true;
      e.reply = '现在是 ' + new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' }) + '。';
    } else if (/^\/骰子/.test(t)) {
      const sides = Math.max(2, Math.min(100, parseInt(t.slice(3), 10) || 6));
      e.cancel = true;
      e.reply = '掷了 ' + sides + ' 面骰子，是 ' + (Math.floor(Math.random() * sides) + 1) + '。';
    } else if (/^\/备忘\s+/.test(t)) {
      const note = t.replace(/^\/备忘\s+/, '').slice(0, 100);
      const notes = api.storage.get('notes', []);
      notes.push(note);
      api.storage.set('notes', notes.slice(-20));
      e.cancel = true;
      e.reply = '记下了：「' + note + '」。';
    }
  });

  // 整点报时开关（状态自动保存）
  let hourly = api.storage.get('hourly', false) === true;
  const item = api.menu.add({
    label: '整点报时', type: 'checkbox', checked: hourly,
    click: ({ checked }) => {
      hourly = checked === true;
      api.storage.set('hourly', hourly);
      item.update({ checked: hourly });
    }
  });
  api.timers.setInterval(() => {
    if (!hourly) return;
    const now = new Date();
    if (now.getMinutes() === 0) api.pet.say('到整点了，' + now.getHours() + ' 点。');
  }, 60000);

  // 面板窗口：文件在插件目录里，通过 IPC 拿到备忘列表
  api.menu.add({
    label: '我的备忘…',
    click: () => api.windows.open({ file: 'panel.html', width: 420, height: 360, title: '我的备忘' })
  });
  api.ipc.handle('list-notes', () => api.storage.get('notes', []));

  // 跟页面脚本通信
  api.renderer.onMessage((data) => {
    if (data && data.type === 'ping') api.renderer.send({ type: 'pong', at: Date.now() });
  });

  api.onDispose(() => api.log('工具箱已清理'));
};
exports.deactivate = () => {};
