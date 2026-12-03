// 打包脚本：生成绿色版（exe + resources/app 明文，含嵌入式 Python 后端）
// 用户数据（密钥 config.json + data/ 记忆）已外置到 %APPDATA%\desktop-pet-frontend，
// 两个版本都不带个人数据：更新时直接覆盖解压即可，数据原样保留。
// npm run build         -> dist/          自己用
// npm run build:clean   -> dist-clean/    可拷给别人（同样无密钥无记忆）
const { packager } = require('@electron/packager');
const path = require('path');
const fs = require('fs');

const CLEAN = process.argv.includes('--clean');
const root = __dirname;
const out = path.join(root, '..', CLEAN ? 'dist-clean' : 'dist');
// 用本地 Electron zip，避免每次打包都去 GitHub 下载（国内网络常超时）
const electronZipDir = path.join(root, '..', 'build', 'electron-zip');

// 打包源是 frontend/backend/（见下方 dir:root），而开发时改的是顶层 backend/。
// 每次构建前同步一次，避免"改了后端却没进包"。
try {
  const srcBackend = path.join(root, '..', 'backend');
  const dstBackend = path.join(root, 'backend');
  if (fs.existsSync(srcBackend)) {
    fs.mkdirSync(dstBackend, { recursive: true });
    // F-P2-48: 同步前清空目标里旧的 .py/.ps1，源端删除/改名的模块才不会残留并被打进包
    const SYNC_EXT = ['.py', '.ps1'];
    for (const f of fs.readdirSync(dstBackend)) {
      if (SYNC_EXT.some((ext) => f.endsWith(ext))) {
        try { fs.rmSync(path.join(dstBackend, f), { force: true }); } catch (e) {}
      }
    }
    for (const f of fs.readdirSync(srcBackend)) {
      if (SYNC_EXT.some((ext) => f.endsWith(ext))) fs.copyFileSync(path.join(srcBackend, f), path.join(dstBackend, f));
    }
  }
} catch (e) {
  console.error('[build] 后端同步失败：' + e.message);
}

packager({
  dir: root,
  name: 'NightCord5',
  appVersion: '1.1.0',
  platform: 'win32',
  arch: 'x64',
  electronVersion: '31.7.7',
  electronZipDir: fs.existsSync(electronZipDir) ? electronZipDir : undefined,
  out,
  // 允许重复构建覆盖旧产物；否则输出目录残留会导致静默跳过、拿到过期包
  overwrite: true,
  asar: false,
  icon: path.join(root, 'assets', 'icons', 'team.ico'),
  ignore: [
    /node_modules[\\/]@electron[\\/]packager/,
    /node_modules[\\/]electron[\\/]/,
    /build\.js$/,
    /\.log$/,
    /window-state\.json$/,
    // 个人数据与配置已外置到 userData，程序包内绝不带（config.example.json 保留）
    /(^|[\\/])config\.json$/,
    /(^|[\\/])data[\\/]/, /(^|[\\/])data$/,
    /__pycache__/,
    /[\\/]runtime[\\/]pip[\\/]/,
    /[\\/]runtime[\\/]Lib[\\/]site-packages[\\/]pip[\\/]/,
    /[\\/]runtime[\\/]Lib[\\/]site-packages[\\/]numpy[\\/]tests/,
    /[\\/]runtime[\\/]Lib[\\/]site-packages[\\/]PIL[\\/]tests/
  ]
}).then(async (paths) => {
  if (!paths || !paths.length) {
    console.error('打包失败：packager 未返回产物路径（输出目录 ' + out + '）');
    process.exit(1);
  }
  const appDir = path.join(paths[0], 'resources', 'app');
  // 兜底：确保包内没有遗留的数据目录/测试音频
  const dataDst = path.join(appDir, 'data');
  if (fs.existsSync(dataDst)) fs.rmSync(dataDst, { recursive: true, force: true });
  const testAudio = path.join(appDir, 'assets', 'voice', 'kanade_test_output.mp3');
  if (fs.existsSync(testAudio)) fs.rmSync(testAudio, { force: true });
  // 两个版本都只带空白配置模板：真正配置在 userData，首次启动由后端生成
  const ex = path.join(root, 'config.example.json');
  if (fs.existsSync(ex)) fs.copyFileSync(ex, path.join(appDir, 'config.example.json'));
  console.log(CLEAN ? '[clean] 不含密钥/记忆/个人数据（全在 userData）' : '[dist] 自己用版，同样不带个人数据');
  console.log('打包完成：', paths.join('\n'));
}).catch((err) => {
  console.error('打包失败：', err);
  process.exit(1);
});
