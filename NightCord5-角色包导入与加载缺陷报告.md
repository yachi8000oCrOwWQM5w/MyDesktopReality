# NightCord#5 v1.1.0 角色包导入与加载缺陷报告

**报告日期：** 2026-11-25
**报告人：** 桌宠角色包作者（Viola 角色包）
**影响版本：** NightCord#5 v1.1.0（`resources/app/package.json` version 1.1.0；手册版本 v1.1.0 / 2026-11-25）
**运行环境：** Windows（win32），用户数据目录 `%APPDATA%\desktop-pet-frontend`
**严重程度：** 高 —— 阻断所有含子目录的第三方角色包导入与显示

---

## 一、结论摘要

制作的 Viola 角色包在程序内自检显示「完整」，但通过软件自带的「角色管理… → 从文件夹导入」安装后，切换到该角色时桌宠直接消失。排查后确认是软件自身的**五个缺陷**（均为已证实、可稳定复现）：

1. **角色包导入器跳过所有子目录**（问题 1）：`install()` 在递归前用扩展名过滤目录，导致 `model/`、`art/` 等目录完全没有被复制。
2. **外来模型缺少 `idleFace` 时启动加载失败**（问题 2）：渲染层硬编码回退到内置角色的表情名 `face_smile_14`，读取失败后整个模型加载流程中断，模型保持透明。
3. **角色包模型绝对路径被当作 `d:` 协议**（问题 2 附带确认）：`main.js` 把 Windows 绝对路径直接交给渲染层 `fetch()`，Chromium 解析为 `d:` 协议，模型/贴图/表情/动作全部加载失败，窗口存在但画布透明。
4. **外部 `model3.json` 的 `Groups` 格式未归一化**（问题 2 附带确认）：写成对象 `{}` 时 `getEyeBlinkParameters()` 调用 `.find()` 抛错，模型加载失败。内置模型是数组，外部模型格式差异未被容错。
5. **自检器不认 model3.json 声明的表情**（问题 3）：`idleFace` 写成合法且存在的 exp3 名称时，自检仍报「待机表情 缺」，因为它只在 `faces/` 目录下按固定后缀找文件。

以上五个问题都不是角色包格式错误导致的；角色包本身符合手册与源码约定。其中问题 3、4 更是「自检通过、界面却全透明」这一最具误导性现象的直接原因。

排查过程中还观察到第四个现象：**有一次完整重启后后端没有自动启动，界面显示「连不上后端」**。但这一点是在角色包改动之后才出现的，暂时不能断定是软件原有缺陷；嵌入式 Python 手动启动完全正常，说明后端代码与依赖本身没有问题。该现象作为「待确认问题」单独列出，不计入已证实的软件缺陷。详见第五节。

---

## 二、问题 1：角色包导入器跳过所有子目录

### 复现步骤

1. 准备一个符合规范的角色包，目录结构包含子目录，例如：

   ```
   viola/
   ├─ character.json
   ├─ lines.js
   ├─ outfits.json
   ├─ avatar.png
   └─ model/
      ├─ casual/
      │  ├─ model3.json
      │  ├─ viola.moc3
      │  └─ textures/*.png
      └─ school/
   ```

2. 启动 NightCord#5 v1.1.0。
3. 右键 →「角色管理…」→「从文件夹导入」，选择上述 `viola` 文件夹。
4. 打开 `%APPDATA%\desktop-pet-frontend\character-packs\viola\`。

### 实际结果

安装目录里只有 6 个根文件：

```
avatar.png
character.json
icon.ico
icon.png
lines.js
outfits.json
```

**没有 `model/` 目录，也没有 `art/` 或 `tools/`。**

随后在「切换角色」中选中该角色，模型文件 404，桌宠窗口变空白/消失。

### 预期结果

导入器应递归复制所有允许扩展名的文件，包括子目录中的 `model3.json`、`.moc3`、`.png`、`.motion3.json`、`.exp3.json`、`.physics3.json`。

### 根因分析

文件：`resources/app/character-packs.js`，函数 `install()`（约 143–179 行）。

```js
const ALLOWED_EXT = new Set([
  '.json', '.js', '.png', '.jpg', '.jpeg', '.webp', '.gif', '.ico',
  '.model3.json', '.moc3', '.physics3.json', '.pose3.json',
  '.motion3.json', '.exp3.json', '.bin'
]);

function isSafeRel(rel) {
  const parts = rel.replace(/\\/g, '/').split('/');
  if (parts.some((p) => p === '..' || p === '.' || p.startsWith('\0'))) return false;
  const ext = path.extname(rel).toLowerCase();
  return ALLOWED_EXT.has(ext) || rel.endsWith('.model3.json');
}

function install(dataRoot, srcDir, id) {
  ...
  const copy = (from, to) => {
    for (const name of fs.readdirSync(from)) {
      const src = path.join(from, name);
      const dst = path.join(to, name);
      const rel = path.relative(resolved, src);
      if (!isSafeRel(rel)) continue;          // ← 缺陷位置
      const st = fs.statSync(src);
      if (st.isDirectory()) {
        fs.mkdirSync(dst, { recursive: true });
        copy(src, dst);
      } else if (st.isFile()) {
        fs.copyFileSync(src, dst);
      }
    }
  };
  copy(resolved, target);
}
```

`isSafeRel(rel)` 在判断是否为目录**之前**被调用。对于目录 `model`，`path.extname('model')` 返回空字符串，不在 `ALLOWED_EXT` 中，于是 `continue` 直接跳过，递归永远不会发生。

### 建议修复

把「路径穿越检查」和「文件扩展名检查」拆开；扩展名检查只作用于文件：

```js
function isSafePath(rel) {
  const parts = rel.replace(/\\/g, '/').split('/');
  return !parts.some((p) => p === '..' || p === '.' || p.includes('\0'));
}

const copy = (from, to) => {
  for (const name of fs.readdirSync(from)) {
    const src = path.join(from, name);
    const dst = path.join(to, name);
    const rel = path.relative(resolved, src);
    if (!isSafePath(rel)) continue;

    // 用 lstatSync 避免符号链接逃逸
    const st = fs.lstatSync(src);
    if (st.isSymbolicLink()) continue;

    if (st.isDirectory()) {
      fs.mkdirSync(dst, { recursive: true });
      copy(src, dst);          // 先递归，不做扩展名过滤
      continue;
    }
    if (st.isFile() && isSafeRel(rel)) {
      fs.copyFileSync(src, dst);
    }
  }
};
```

同时建议增加回归测试：导入一个含 `model/casual/model3.json` 的包，断言该文件存在。

---

## 三、问题 2：外来模型缺少 `idleFace` 时启动加载失败

### 复现步骤

1. 手动把完整 Viola 包复制到 `character-packs/viola/`（绕过问题 1）。
2. `character.json` 中 `idleFace` 留空、`faceMap` 为空。
3. 启动桌宠并切换到薇欧拉。

### 实际结果

桌宠窗口空白/透明，看起来像「角色不见了」。日志或控制台可见 `[角色] Live2D 加载失败`。

### 预期结果

外来角色包没有配置 `idleFace` 时应能正常显示；至少应降级到可用表情或空表情，而不是中断整个模型加载。

### 根因分析

文件：`resources/app/renderer.js`。

角色信息加载处：

```js
IDLE_FACE = info.idleFace || faceMap['face_smile_14'] || 'face_smile_14';
```

模型加载处（主 `try` 块内）：

```js
const idleFaceMotion = await loadMotion('face', IDLE_FACE);
calmBase = Object.assign({}, idleFaceMotion.sample(0));
...
faceLayer.play(idleFaceMotion, { loop: true, fade: 0.6, strength: 0.65 });
```

`face_smile_14` 是内置 SEKAI 模型的表情名。外来模型（包括本例从《Our Notes》资源还原的 Cubism 5 模型）没有这个表情，`loadMotion()` 抛出错误，导致后续 `faceLayer.play()`、`setIdle()`、`pixiApp.ticker.add(tick)` 等初始化步骤全部跳过，模型停在 `alpha = 0` 的透明状态。

catch 块虽然尝试 `live2dModel.alpha = 1`，但此时渲染循环尚未注册，画布可能仍处于热切换淡出状态（`opacity:0`），用户仍然看不到角色。

### 建议修复

方案 A（推荐）：从 `model3.json` 的声明中挑一个可用表情作为待机表情，而不是硬编码：

```js
let idleFaceMotion;
try {
  idleFaceMotion = await loadMotion('face', IDLE_FACE);
} catch (e) {
  const fallback = window.ModelRefs && modelRefs.faces
    ? modelRefs.faces.values().next().value : null;
  if (fallback) {
    try { idleFaceMotion = await loadMotion('face', fallback); }
    catch (e2) { idleFaceMotion = null; }
  }
  if (!idleFaceMotion) {
    idleFaceMotion = new window.PetMotion({ Meta: { Duration: 1, Loop: true }, Curves: [] });
  }
}
```

方案 B：至少在加载失败时不中断，使用空 motion 继续初始化渲染循环：

```js
const idleFaceMotion = await loadMotion('face', IDLE_FACE)
  .catch(() => new window.PetMotion({ Meta: { Duration: 1, Loop: true }, Curves: [] }));
```

另外建议一并处理其他硬编码表情名，例如聊天情绪反应 `FACE_FOR_MOOD` 中的 `face_smile_01`、`face_sad_01` 等，以及欢迎语里的 `playFace('face_smile_01')` 和待机动作 `w-normal01-nod`。这些目前被 `playFace().catch(() => {})` 吞掉，只会显示「表情加载失败」提示，不影响主流程，但体验同样不好。可统一走 `ModelRefs.resolve()` 的三级查找，失败时回退到声明列表里的第一个表情/动作。

### 另一个已确认的致命点：角色包模型绝对路径未转成 file URL

排查中还确认了一个更隐蔽的问题：角色包的 `character.json` 中 `model` 是相对包目录的路径，`main.js` 用 `characterPacks.resolvePackAsset()` 解析后得到 Windows 绝对路径，例如：

```
D:\...\character-packs\viola\model\casual\model3.json
```

这个字符串被直接传给渲染层，而渲染层用 `fetch(modelPath)` 加载。Chromium 会把 Windows 盘符当成 URL scheme：

```js
new URL('D:\\foo\\model3.json', 'file:///C:/app/index.html').href
// => 'd:////foo////model3.json'
```

于是 `fetch()` 请求 `d:` 协议，模型、贴图、表情、动作全部加载失败；窗口仍然存在且置顶，但画布完全透明，用户看到的就是「切换到角色后桌宠消失」。

内置角色使用相对路径 `assets/model/...`，所以不受影响。

**修复建议**（已在本地测试包上应用，备份为 `main.js.bak`）：

```js
const { pathToFileURL } = require('url');

function toRenderPath(p) {
  if (!p || !path.isAbsolute(p)) return p;
  return pathToFileURL(p).href;   // D:\... -> file:///D:/...
}

// resolveOutfitModel 返回值
return toRenderPath(item.model || list[0].model);

// 角色包配置
if (pack.config.model) {
  character.model = toRenderPath(characterPacks.resolvePackAsset(pack.dir, pack.config.model));
}
```

这是第三方角色包「自检完整但界面空白」的根因之一，建议优先修复。

### 第三个已确认的致命点：`model3.json` 的 `Groups` 格式

即使路径修好，如果角色包生成的 `model3.json` 里 `Groups` 写成对象 `{}`，`cubism4.min.js` 的 `getEyeBlinkParameters()` 会对它调用 `.find()`，抛出：

```
TypeError: t.find is not a function
    at Xe.getEyeBlinkParameters (cubism4.min.js)
```

结果同样是模型加载失败、窗口透明。内置模型的 `Groups` 是数组：

```json
[
  { "Ids": [], "Name": "EyeBlink", "Target": "Parameter" },
  { "Ids": [], "Name": "LipSync", "Target": "Parameter" }
]
```

本包生成脚本 `tools/fetch_bdon_model.mjs` 已修正为数组格式；开发者也可在加载前对 `Groups` 做类型归一化，避免外部模型格式差异导致整个角色不可用。

---

## 四、问题 3：自检器不识别 model3.json 声明的待机表情

### 复现步骤

1. 在 `character.json` 中把 `idleFace` 设为 `exp_idle01`。
2. 该表情在 `model/casual/model3.json` 的 `FileReferences.Expressions` 中声明，实际文件为 `model/casual/expressions/exp_idle01.exp3.json`，文件存在。
3. 在角色管理面板点「自检」。

### 实际结果

```
待机表情  缺  exp_idle01
结果：不完整，缺 1 项
```

### 预期结果

自检应识别 `model3.json` 中声明的表情，结果为「完整」。

### 根因分析

文件：`resources/app/character-packs.js`，函数 `validate()` 内：

```js
const checkRef = (name, file, dir) => {
  if (!file) return;
  const abs = path.isAbsolute(file) ? file : path.join(md, dir, file);
  if (!fs.existsSync(abs) && !fs.existsSync(abs + '.motion3.json')) {
    missing.push(name);
    say(name, '缺', file);
  }
};
if (cfg.idleFace) checkRef('待机表情', cfg.idleFace, 'faces');
```

问题：

- 只检查 `faces/<name>` 和 `faces/<name>.motion3.json`；
- 不检查 `.exp3.json`；
- 不读取 `model3.json` 的 `FileReferences.Expressions` 声明；
- 与 `renderer.js` / `model-refs.js` 实际使用的「显式 map > model3 声明 > 目录约定」三级解析规则不一致。

因此一个功能上完全正确的角色包，自检会误报不完整。

### 建议修复

让自检复用与运行时一致的解析逻辑，或至少扩展候选路径：

```js
const checkRef = (name, file, dir) => {
  if (!file) return;
  const candidates = [
    path.join(md, dir, file),
    path.join(md, dir, file + '.motion3.json'),
    path.join(md, dir, file + '.exp3.json')
  ];
  // 再补上 model3.json 中 Expressions/Motions 声明解析出的路径
  const declared = parseModel3Refs(modelAbs);
  if (declared.faces.has(file)) candidates.push(path.join(md, declared.faces.get(file)));
  if (declared.motions.has(file)) candidates.push(path.join(md, declared.motions.get(file)));
  if (!candidates.some((p) => fs.existsSync(p))) {
    missing.push(name);
    say(name, '缺', file);
  }
};
```

---

## 五、待确认现象：一次重启后后端未自动启动

> **重要说明：** 这一节记录的是观察结果，不是已证实的软件缺陷。该现象出现在角色包改动之后，也可能是环境、启动方式或本次改动引起的偶发情况。报告人不建议把它直接当作软件 bug 处理，建议开发者按下节的验证步骤先复现。

### 现象

某次完整重启桌宠后，界面提示「连不上后端」。当时检查发现：

- `127.0.0.1:8000` 没有监听进程，只有之前的 `TIME_WAIT` 连接；
- 进程列表里只有 `NightCord5.exe` 主进程及其 Electron 子进程，没有嵌入式 Python 后端进程；
- 手动用完全相同的命令启动后端，一切正常。

由于排查过程中多次启停进程、并通过非交互方式启动过程序，**无法排除这些操作对观察结果的影响**。

### 验证过程

按 `main.js` 的启动命令手动执行：

```bash
cd resources/app/backend
set PET_USER_DATA=%APPDATA%\desktop-pet-frontend
..\runtime\python.exe -m uvicorn main:app --port 8000 --host 127.0.0.1
```

输出：

```
INFO:     Started server process [50860]
INFO:     Waiting for application startup.
INFO:     Application startup complete.
INFO:     Uvicorn running on http://127.0.0.1:8000
```

进一步测试：

```
GET  /api/health        -> 200
GET  /api/state         -> 200
POST /api/role/set {"id":"viola"} -> 200
GET  /api/state         -> 200
后端进程保持存活
```

说明后端代码与依赖在该数据目录下可以正常启动；角色包配置没有表现出会直接导致后端崩溃。

### 可能的代码薄弱点（未证实为本次现象的根因）

文件：`resources/app/main.js`，`ensureBackend()`（约 319–365 行）与启动调用（约 955 行）。

```js
backendProc = spawn(py, ['-m', 'uvicorn', 'main:app', '--port', '8000', '--host', '127.0.0.1'], {
  cwd: backendDir,
  windowsHide: true,
  stdio: 'ignore',          // ← 所有 stdout/stderr 被丢弃
  detached: false,
  env: Object.assign({}, process.env, { PET_USER_DATA: DATA_ROOT })
});
backendProc.on('error', (e) => console.error('[backend] spawn 失败', e));
backendProc.on('exit', () => {
  backendProc = null;
  if (stoppingBackend || backendRestarts >= MAX_BACKEND_RESTARTS) return;
  backendRestarts++;
  setTimeout(() => { ensureBackend().catch(() => {}); }, 1000);
});
```

从代码上看，以下几点值得改进，但**尚不能确认就是本次现象的原因**：

1. `stdio: 'ignore'` 会丢弃后端所有输出，一旦启动失败很难归因。
2. 自动拉起只覆盖「spawn 成功后又退出」；如果进程从未成功 spawn，或启动瞬间 `backendAlive()` 误判，后续没有兜底。
3. 没有运行时健康守护，后端消失后不会自动恢复。
4. `createWindow()` 先于后端启动，渲染层可能在后端尚未就绪时就提示连接失败。

### 建议验证步骤（先复现，再决定是否修复）

1. 在干净状态下启动桌宠，不做任何角色包导入，确认后端是否正常监听 `8000`。
2. 只加入 Viola 包但不切换角色，再次启动，确认后端状态。
3. 切换到 Viola 后启动，确认后端状态。
4. 若能稳定复现，把 `stdio: 'ignore'` 改为写 `logs/backend.log` 后再测，拿到真实错误。

### 若确认复现，建议修复

1. 把后端 stdout/stderr 追加到用户数据目录下的日志文件，例如 `logs/backend.log`，而不是 `'ignore'`。
2. `spawn` 失败时记录明确错误，并立即重试或提示用户。
3. 启动后设置周期性健康检查（例如每 5 秒），发现后端消失就重新调用 `ensureBackend()`，独立于 `exit` 事件。
4. `ensureBackend()` 不要把「启动瞬间 health 通过」当作永久成功；若随后 health 连续失败，应重新拉起。
5. 在后端真正就绪后再通知渲染层，或让渲染层区分「正在启动」和「启动失败」，避免误导性的错误提示。
6. 后端就绪后同步角色的调用建议加日志与重试：当前 `/api/role/set` 请求用 `.on('error', () => {})` 静默吞掉失败。

### 临时规避（用户侧）

在启动桌宠前，先在一个常开的终端里手动运行：

```bash
cd "<程序目录>\NightCord5-win32-x64\resources\app\backend"
set PET_USER_DATA=%APPDATA%\desktop-pet-frontend
..\runtime\python.exe -m uvicorn main:app --port 8000 --host 127.0.0.1
```

保持该终端运行，再启动桌宠即可。这不是正式修复，只是验证后端可用性的手段。

---

## 六、当前工作区中的临时规避方式（仅供开发者复现参考）

为了让 Viola 包在 v1.1.0 上可用，我们做了以下规避，不建议作为正式方案：

1. 不使用「从文件夹导入」，改为手动整包复制；另外写了 `tools/install_pack.mjs` 做递归复制。
2. `character.json` 设置 `idleFace: "exp_idle01"`。
3. 在两套模型的 `faces/` 目录下各放一份 `exp_idle01.motion3.json` 占位文件，只为让自检通过；运行时实际读取的是 `expressions/exp_idle01.exp3.json`。
4. 生成本地测试包的 `main.js` 补丁（新增 `toRenderPath()` 转 `file:///`），备份为 `main.js.bak`。**程序升级会覆盖此补丁，必须由开发者正式修复。**
5. 生成脚本 `tools/fetch_bdon_model.mjs` 里把 `Groups` 直接写成内置模型同款数组格式，绕开格式未归一化的问题。
6. 在 `faces/` 和 `motions/` 下补齐程序写死的内置表情/动作名别名文件（如 `face_smile_01`、`w-normal01-nod`），消除「表情/动作加载失败」提示。

这些规避说明上述缺陷都真实存在，且都可以由软件侧一次修复后消除；届时本包可移除全部规避文件。

---

## 附：动作系统设计建议（非阻断，改善外来角色体验）

排查过程中对比了内置角色与外来角色的动作调度，以下几点建议开发者纳入正式修复，可显著提升第三方角色的自然度：

1. **待机动作应做成两层**：`renderer.js` 的 `setIdle()` 固定循环 `w-normal01-pose`，应在角色包 `lines.js` 提供 `w-normal01-pose` 别名时尊重该映射；基础站姿应是安静、首尾为 0 的循环动作，而 `IDLE_MOVES` 池里的短动作播完后要 `onEnd → setIdle()` 回到站姿。当前外来模型若把站姿映射成大动作，会一直重复同一个手势。
2. **硬编码内置表情/动作名应统一走解析规则**：`FACE_FOR_MOOD`、`playFace('face_smile_01')`、`w-normal01-nod`、`w-adult15-sleep` 等目前只被 `.catch(() => {})` 吞掉并弹提示，建议走 `ModelRefs.resolve()` 三级查找，失败时回退到 `model3.json` 声明列表里的第一个，而不是要求第三方包伪造别名文件。
3. **外来模型的 layer 图层参数应可选用**：Our Notes 等新模型含 `paramArmL_layer` 等图层参数，值在 0/-1 间跳变时手臂部件会在动作交叉淡入中出现半透明残影。建议在加载后提供开关或自动归一化，避免第三方作者被迫改写动作曲线。

---

## 七、环境与补充信息

- 程序版本：NightCord#5 v1.1.0
- 程序路径：`D:/土豆研究所/桌宠/NightCord5-v1.1.0-测试包/NightCord5-win32-x64/resources/app/`
- 用户数据目录：`C:\Users\nightbug\AppData\Roaming\desktop-pet-frontend`
- 角色包 id：`viola`
- 模型来源：《BanG Dream! Our Notes》剧情资源（bdon.moe），Cubism 5 `moc3`（文件头 `MOC3` + 版本 5）
- 程序自带 Cubism Core 含 `MocVersion_50` 常量，可加载该版本模型；模型本身无版本兼容问题

---

## 八、建议修复优先级

| 优先级 | 问题 | 理由 |
|---|---|---|
| P0 | 问题 1：导入跳过子目录 | 直接导致所有第三方包无法正确安装 |
| P0 | 问题 2：`idleFace` 回退导致加载失败 | 直接导致角色不可见 |
| P0 | 角色包模型绝对路径被当作 `d:` 协议 | 自检完整但模型/贴图/表情全部加载失败，画布透明 |
| P1 | 外部 `model3.json` 的 `Groups` 格式未归一化 | `{}` 会触发 `t.find is not a function`，模型加载失败 |
| P1 | 问题 3：自检误报 | 误导作者，降低可用性 |
| P2 | 其他硬编码表情/动作名统一走解析规则 | 改善外来角色的表情与动作体验 |
| 待确认 | 后端一次未自动启动 | 仅在改动后观察到一次，手动启动正常；先按第五节步骤复现，不计入已证实缺陷 |

---

## 九、期望的最终行为

1. 通过「从文件夹导入」可以完整安装任何符合规范的角色包，包括嵌套的 `model/` 目录。
2. 外来角色包即使不写 `idleFace`，也能正常显示；有声明表情时使用声明中的第一个作为待机表情。
3. 自检器按运行时同一套解析规则判断文件是否存在，不再误报。
4. 所有硬编码的内置表情/动作名在找不到文件时优雅降级，而不是报错或静默失效。
