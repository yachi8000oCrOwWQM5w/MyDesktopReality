# MyDesktopReality · 可扩展角色的 Live2D 桌宠引擎

[![repo](https://img.shields.io/badge/github-MyDesktopReality-blue?style=flat-square)](https://github.com/yachi8000oCrOwWQM5w/MyDesktopReality)

一个把"角色"当作**数据**而不是代码的桌面陪伴引擎：对话、记忆、群聊、创作工具、小游戏、生活模拟都是通用能力，换角色只需替换角色包与模型。你可以导入已有授权的 Cubism 模型，也可以画一个完全属于自己的角色放进来。

## 仓库内容 / 素材获取

本仓库只收**源码与文档**。以下内容因体积与版权原因**不在仓库里**，请从 Releases 页下载或自行准备：

| 内容 | 获取方式 |
|---|---|
| Live2D 模型（`frontend/assets/model/`） | Releases 下载，或自行导入你有授权的 Cubism 4 模型 |
| 参考音频（`frontend/assets/voice/`） | Releases 下载；仅用于克隆音色，不含密钥 |
| Python 运行时（`frontend/runtime/`） | 从 Releases 的便携包获取，或按 `backend/requirements.txt` 自行安装 |
| 打包好的程序 | Releases 页的 zip |

配置文件 `config.json` 含 API 密钥，**不会进仓库**；仓库里只有 `config.example.json` 模板。
角色音色 ID 绑定个人账号，不能直接分享；`NightCord5-角色音色材料包.zip` 提供的是可自行克隆的参考音频与原文。

> 版权说明：角色形象与声音素材归各自权利人所有，本项目仅作个人桌宠用途。

自用、高度定制的 Live2D 桌宠。当前阶段：**云 API 先跑通，热键说话，截图按需触发，Live2D 先用占位**。

## 你现在会什么 / 这套东西用什么

你熟悉 C：一个 `main()`、顺序调函数、自己管内存、用 socket 传数据。  
这个项目不是一个 exe，而是三个程序同时跑：

| C 里的概念        | 这个项目里对应什么                            |
| ------------- | ------------------------------------ |
| `main()` 一个进程 | Electron 窗口 + Python 后端 + 云 API，三个进程 |
| 函数返回值         | HTTP 请求 / JSON 响应                    |
| `socket` 发结构体 | HTTP POST 发 JSON 字符串                 |
| `malloc/free` | Python / JS 自动管理，不需要你手动释放            |
| 数组 / 缓冲区      | 音频采样数组、图片字节数组                        |
| Win32 建窗口     | Electron 建窗口（HTML/CSS/JS 画界面）        |
| 读文件           | 配置文件 `config.json` 存 API key 和角色设定   |
| `curl` 上传文件   | ASR 把 WAV 发给云，拿回文字                   |

## 数据流

```
你说话 → 热键/唤醒词 → ASR（云） → LLM（云）
                                      ↓
                              需要看屏时 → 截图 → 视觉模型 → 回到 LLM
                                      ↓
                                  TTS（云） → 音频 → 频谱口型 → Live2D
```

## 目录

```
桌宠/
├── config.example.json     # 配置样例，复制成 config.json 后填 key
├── backend/
│   ├── main.py             # FastAPI 后端：对话、转写、截图、接口预留
│   └── requirements.txt
└── frontend/
    ├── package.json
    ├── main.js             # Electron 主进程：窗口 + 全局热键
    ├── preload.js          # 把主进程事件安全暴露给页面
    ├── index.html          # 界面（角色目前是占位方块）
    └── renderer.js         # 录音、调后端、显示气泡
```

## 跑起来

### 1. 配置

复制 `config.example.json` 为 `config.json`，填入：

- `llm.api_key`：任意 OpenAI 兼容服务（DeepSeek / 硅基流动 / OpenAI 都行）
- `asr.api_key`：硅基流动或其他 OpenAI 兼容转写服务
- `vision.api_key`：支持图片输入的多模态模型服务

**不要把 config.json 提交到任何仓库。**

### 2. 后端

```bash
cd "D:/大学/闲暇/桌宠/backend"
python -m pip install -r requirements.txt
python -m uvicorn main:app --reload --port 8000
```

验证：`curl http://127.0.0.1:8000/health`

### 2.5 设置窗口（推荐）

后端启动后，在桌宠身上右键 → "设置…"，或按 `F12` 打开设置窗口。可以填角色设定、聊天/ASR/视觉的 API 地址与密钥、TTS 音色、看屏触发词、热键。密钥留空表示沿用已保存的值，保存后立即生效，写在 `config.json`（不会显示在窗口里）。

### 3. 前端

```bash
cd "D:/大学/闲暇/桌宠/frontend"
npm install
npm start
```

按 `Alt + Space` 开始录音，再按一次结束，文字和回复会显示在气泡里。  
点"试听"按钮可以直接听 TTS 并看口型，不需要填 API key（但需要后端在跑）。  
窗口下方有"小 / 中 / 大 / 归位"四个按钮；直接拖动人物区域可以移动窗口，位置会存到 `frontend/window-state.json`。

### 渲染骨架

渲染层的基础结构：

- **气泡空间**：窗口上方预留 160px 透明区，气泡固定在顶部，不再压住人物；模型按正常高度缩放。
- **人物区域**：用 `REGIONS.full` 定义模型实际人物范围，缩放按 `min(宽度/人物宽, (基础高度-92)/人物高)` 计算。不同模型的绘制范围不同，若素材本身没画到脚，显示到膝盖附近属于模型原始设计，不是布局截断。
- **动作分层**：`frontend/motion.js` 自己解析 `.motion3.json` 曲线，分身体层和表情层播放，切换时淡入淡出；手型参数直接切换不渐变。
- **待机行为**：默认循环 `face_breath_01`，每 25–45 秒随机播一个身体小动作；`window.__pet.react(mood)` 可以按情绪切表情。
- **口型**：TTS 播放时用 AnalyserNode 读 RMS，写 `ParamMouthOpenY` / `ParamMouthForm`；动作层不会覆盖嘴型，因为嘴型在每帧最后写入。

> 如果窗口起不来、报 `Cannot read properties of undefined (reading 'whenReady')`，是环境变量 `ELECTRON_RUN_AS_NODE=1` 在作怪。用 `env -u ELECTRON_RUN_AS_NODE npm start` 启动。

## 当前完成度

- [x] 完整桌宠骨架：透明置顶窗口、拖动、三档缩放（小/中/大）、归位、位置记忆
- [x] 鼠标穿透：默认穿透，仅人物实体/UI 上捕获鼠标；右键菜单、托盘显示/隐藏
- [x] 全屏/专注状态检测（dnd.js），菜单可查看状态
- [x] 可视化设置窗口：填 API 密钥、模型、人设、触发词，保存即生效
- [x] 全局热键 + 浏览器录音
- [x] 云 ASR 转文字
- [x] 云 LLM 对话（含记忆）
- [x] 截图 + 视觉描述（指代性话语触发）
- [x] TTS 播放（多种云合成可切换，失败自动退回纯文字）
- [x] 频谱 viseme 口型（播放音频时读 RMS 驱动 `ParamMouthOpenY` / `ParamMouthForm`）
- [x] Live2D 模型渲染（自动眨眼 + 鼠标跟随，支持表情映射）
- [x] 陪伴面板 / 记忆面板：工作台式功能入口、时间轴、四类卡片、维护工具
- [x] 记忆显微镜：用正式召回链路检索，显示分槽、分数和出处
- [ ] 唤醒词（目前只有热键）
