'use strict';
// 最小插件：右键 → 插件 → 打个招呼
exports.activate = (api) => {
  api.log('示例插件已启动');
  api.menu.add({
    label: '打个招呼',
    click: () => api.pet.say('嗯，插件已经能用了。', { mood: 'happy', ja: 'うん、プラグインが つかえるよ。' })
  });
};
exports.deactivate = () => {};
