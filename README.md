# MyDesktopReality

一个可扩展角色的 Live2D 桌宠：在桌面上陪你聊天、记事情，也有一群角色在群里自己说话。角色是数据，换角色只需替换角色包和模型。

## 功能

- **对话**：文字聊天、语音输入（ASR）、语音播报（TTS），回复带口型与表情
- **记忆**：对话写进本地时间线，按召回链路检索；有陪伴面板、记忆面板和记忆显微镜
- **群聊**：多个角色在群里回应你，也能在你不说话时自己聊几句；聊天按群隔离并共享记忆
- **创作工具**：写谱、弹奏、歌词、画室、视频、合奏
- **小游戏**：五子棋 / 斗地主 / 飞行棋 / UNO，可参与也可围观，角色之间能自己玩并聊天
- **生活**：今日安排、日记、梦、提醒、生活体感
- **扩展**：插件系统 + 角色包机制

## 环境要求

- Windows 10/11
- Python 3.10+（后端）
- Node.js 18+（前端）

## 本地部署

### 1. 配置

复制 `config.example.json` 为 `config.json`，填入你自己的 API 密钥：

- `llm`：OpenAI 兼容的对话服务
- `asr`：OpenAI 兼容的转写服务
- `vision`：支持图片输入的多模态服务

> `config.json` 不会被提交到仓库。密钥也可以在安装后的设置窗口里填写。

### 2. 后端

```bash
cd backend
python -m pip install -r requirements.txt
python -m uvicorn main:app --port 8000
```

验证：`curl http://127.0.0.1:8000/health`

### 3. 前端

```bash
cd frontend
npm install
npm start
```

启动后桌宠出现在桌面上。右键或托盘可打开设置、陪伴面板、记忆面板、群聊与创作工具。

> 若启动时报 `Cannot read properties of undefined (reading 'whenReady')`，先执行 `env -u ELECTRON_RUN_AS_NODE npm start`。

## 数据 / 隐私

- 对话、记忆、设置、角色数据全部保存在本机，不上传
- API 密钥只存在本机配置文件里
- 不打包模型与音频素材；角色形象与声音素材归各自权利人所有

## 目录结构

```
.
├── config.example.json   # 配置模板
├── backend/              # FastAPI 后端：对话、记忆、群聊、转写、TTS
└── frontend/             # Electron 前端：窗口、渲染、面板、插件、小游戏
```

模型、音频素材、Python 运行时与打包好的程序从 Releases 页获取。
