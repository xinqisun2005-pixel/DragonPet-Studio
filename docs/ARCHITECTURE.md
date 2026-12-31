# DragonPet 底层架构设计文档

## 1. 设计目标与选型依据

本项目针对以下核心约束设计：
1. **终端用户零前置插件**：通过 Electron 将 Chromium + Node.js 运行时整体打包进安装包（Windows `.exe` / 便携版、macOS `.dmg`、Linux `.AppImage` / `.deb`），**终端用户不需要提前安装 Python、Node.js、.NET 或额外语音引擎**。
2. **跨平台一致性（Windows / macOS / Linux）**：
   - 使用纯 TypeScript + Web APIs（Canvas 2D、MediaRecorder、Web Audio API）+ Node 原生 `fetch` / `FormData`，**零原生 C++ `node-gyp` 依赖**，避免跨平台编译报错。
   - **Windows / macOS**：通过 `setIgnoreMouseEvents(ignore, { forward: true })` + 渲染层 Alpha 碰撞掩码实现像素级透明点击穿透。
   - **Linux**：X11 / XWayland 环境下透明穿透工作正常；针对 Wayland 安全模型限制，启动时自动检测 `WAYLAND_DISPLAY`，在设置面板提示并在系统托盘保留“全局锁定穿透/打开对话”逃生入口。
3. **兼容低价/轻量 AI 模型（如 `deepseek-v4.1-flash-1017`）**：
   - 主进程 [aiService.ts](file:///d:/%E4%BD%9C%E4%B8%9A/desktop_pet/src/main/aiService.ts) 实现标准 OpenAI-Compatible `/chat/completions` 接口。
   - 内置 **轻量模型兜底约束（`weakModelGuardrails`）**：强制 1~3 句气泡短文本输出、末尾附带 `[mood:...]` / `[action:...]` 标签，并做别名映射与容错正则剥离，降低小模型跑偏或输出大段 Markdown 的概率。
4. **双模输入（打字 + 免插件语音识别）**：
   - 前端 [VoiceRecorder.ts](file:///d:/%E4%BD%9C%E4%B8%9A/desktop_pet/src/renderer/engine/VoiceRecorder.ts) 直接通过浏览器 `MediaRecorder` + `OfflineAudioContext` 将麦克风录音重采样为 `16kHz` 单声道 WAV，再交由主进程发送至 OpenAI Whisper 兼容 `/audio/transcriptions` 接口，无需本地部署 FFmpeg 或数百 MB 离线语音模型。
5. **行为可控 + 拖拽物理**：
   - [PetStateMachine.ts](file:///d:/%E4%BD%9C%E4%B8%9A/desktop_pet/src/renderer/engine/PetStateMachine.ts) 管理 `idle / walk / dragged / falling / land / pat / sleep / talk / custom` 状态机。
   - 鼠标按住拖拽超过 4px 进入 `dragged`（切换“被拎起”表情并按水平拖拽速度倾斜摇摆），松手后根据显示器 `workArea`（自动避让任务栏/Dock）执行重力下落与落地缓冲。
6. **物理隔离与热加载 Mod 机制**：
   - [modManager.ts](file:///d:/%E4%BD%9C%E4%B8%9A/desktop_pet/src/main/modManager.ts) 注册安全自定义协议 `pet-mod://<modId>/<path>`（带目录穿越防护）。
   - 安装包内部仅随附纯原创极简基础宠 `builtin-mods/origin-orb/`；而 `D:\作业\desktop_pet\mods`、`.exe` 同级 `mods/`、系统 `userData/mods/` 以及用户在设置中指定的路径均作为**外部独立 Mod 文件夹**扫描，支持热重载且完全不与底层二进制混包。

---

## 2. 目录结构

```text
desktop_pet/
├── mods/
│   └── gpt-dragon-girl/       # 内置默认白龙娘 Mod
├── scripts/
│   └── dev.mjs                # 跨平台开发启动脚本
├── src/
│   ├── shared/
│   │   └── types.ts           # 主进程 / 渲染进程 / Mod 公共契约
│   ├── main/
│   │   ├── index.ts           # 应用入口、pet-mod:// 协议、IPC 注册
│   │   ├── config.ts          # 配置文件持久化
│   │   ├── modManager.ts      # Mod 扫描、校验与安全资源服务
│   │   ├── aiService.ts       # LLM 对话 + Whisper 语音识别客户端
│   │   └── windowManager.ts   # 透明置顶窗、设置窗、系统托盘与多屏工作区
│   ├── preload/
│   │   └── index.ts           # contextBridge 安全 API 暴露
│   └── renderer/
│       ├── engine/
│       │   ├── ChromaSpriteRenderer.ts # 帧动画渲染、绿幕抠图、像素穿透掩码
│       │   ├── PetStateMachine.ts      # 行为模式、拖拽拎起与重力掉落物理
│       │   └── VoiceRecorder.ts        # 麦克风采集与 16kHz WAV 编码
│       ├── views/
│       │   ├── PetStageView.ts         # 桌面浮窗交互、气泡与语音/文字输入框
│       │   └── SettingsView.ts         # 独立设置与 Mod 管理中心
│       ├── styles/main.css
│       ├── index.html
│       └── main.ts
├── docs/
│   ├── ARCHITECTURE.md
│   └── MODDING.md
├── electron-builder.yml
├── package.json
├── tsconfig.json
├── tsconfig.node.json
└── vite.config.ts
```

---

## 3. 后续扩展预留接口

- **Live2D / VRM 渲染器扩展**：[ChromaSpriteRenderer.ts](file:///d:/%E4%BD%9C%E4%B8%9A/desktop_pet/src/renderer/engine/ChromaSpriteRenderer.ts) 实现了统一的 `PetRenderer` 接口（`loadMod` / `setAnimation` / `isOpaqueAt` 等）。后续可在保留同一套状态机与 Mod 协议的前提下，新增 `Live2DRenderer` 来承载 `renderType: "live2d"` 的 `.moc3` 模型 Mod。
