# DragonPet Studio — 基于 OpenCode 2.6.6 的轻量化桌面 AI 智能体

[![Electron](https://img.shields.io/badge/Electron-45-161615?style=flat-square&logo=electron)](https://www.electronjs.org/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5-161615?style=flat-square&logo=typescript)](https://www.typescriptlang.org/)
[![OpenCode](https://img.shields.io/badge/OpenCode-2.6.6-f05a28?style=flat-square)](https://opencode.ai/)
[![License: MIT](https://img.shields.io/badge/License-MIT-161615?style=flat-square)](./LICENSE)

**DragonPet Studio** 是一款融合 **透明桌面宠物陪伴** 与 **OpenCode 2.6.6 本地智能体内核** 的开源 Windows 桌面 AI 工作台。它不仅能在 Windows 11 桌面上陪伴互动，更能通过统一工具调度、离线语音、视觉截屏识错、任意路径外部 Skills 与工作区交互审批，安全可靠地完成日常开发与桌面辅助任务。

> 🎬 **1080p 高清功能演示视频**：可在右侧 [Releases (v0.2.0)](https://github.com/xinqisun2005-pixel/DragonPet-Studio/releases/tag/v0.2.0) 直接下载观看 `DragonPet-Studio-Demo-1080p.mp4`。

---

## 核心特性

### 1. OpenCode 2.6.6 托管内核 + 本地插件桥接
- 启动时自动拉起托管式 `opencode serve` 后端（随机本地端口 + Basic Auth 鉴权）与本地 `127.0.0.1` Desktop Bridge。
- 通过官方 `@opencode/plugin` 目录插件（[plugins/dragonpet-opencode-plugin](./plugins/dragonpet-opencode-plugin)）无缝融合 **28 项统一工具**（OpenCode 原生工具 + 17 项桌面自定义工具），支持流式输出、会话持久化与完整工具调用审计。

### 2. 暖骨纸感 × 哑光炭黑 Studio 三栏工作台
- **50/50 分屏首页**：暖骨纸感 `#EEEDE7` 与 60fps 离屏预烘焙同心文字轨环画布。
- **丝滑交互动效**：侧边栏哑光炭黑滑块磁吸切页、顶部无缝滚动跑马灯状态胶囊、ASCII 像素块溶解切页转场、打孔票据式审批卡片与机械滚轮数字切换。
- **右侧热敏小票风监测栏**：实时 CPU / 内存读数、点状引导线运行环境清单与暗黑终端调用流。

### 3. 桌面常驻宠物与纯本地离线语音
- 透明无边框置顶窗口，支持鼠标穿透锁定、拖拽物理摆动、自定义角色 Mod 热加载（`pet-mod://` 安全协议 + 纯色背景实时抠图）。
- 集成 **SenseVoice ONNX 本地离线语音转文字**（零云端音频接口费用，快捷键 `Alt + Shift + V` 一键唤起），同时支持 Whisper 兼容接口切换。
- 桌宠悬浮窗内置实时 CPU / 内存监测胶囊、快捷操作 HUD、模型秒切与动态气泡。

### 4. 视觉截屏识错、隔离浏览器与任意路径 Skills
- **一键截屏识错**：支持全屏（`Alt + Shift + P`）与交互式框选区域截图（`Alt + Shift + X`），先预览确认再发送；长报错自动在工作区生成结构化 `.md` 诊断文档，支持聊天框一键调用 VS Code 打开。
- **隔离浏览器排错**：拉起独立 Profile 的 Edge / Chrome 进行前端页面与控制台报错排查，绝不触碰个人账号 Cookie。
- **任意路径 Skills 生态**：支持挂载本机任意位置的 `SKILL.md` 技能目录，在输入框键入 `/技能名` 即可直接调用。
- **云端 / 本地模型自由切换**：同一界面秒切 DeepSeek 等云端 API 预设与本地 Ollama / KoboldCpp / llama.cpp / GGUF 模型。

### 5. 工作区交互审批与越界硬拦截
- **双安全模式一键切换**：
  - **工作区交互审批（默认）**：文件修改与命令执行前逐条弹出炭黑打孔审批票据，支持「允许本次 / 信任本会话 / 拒绝」。
  - **保守草稿模式**：禁用终端与工作区直写，仅允许写入专属草稿目录。
- **插件层越界硬拦截**：在 `permission.hook('evaluate')` 底层强制拦截 `../` 越界路径、二进制文件覆写与高危系统命令（如 `rm -rf /` 等）。
- **白名单应用与网址启动**：支持用户自由增删改常用软件与网址白名单，以及防冲突全局快捷键录制。

---

## 目录结构

```text
DragonPet-Studio/
├── src/
│   ├── main/
│   │   ├── opencode/          # OpenCode 2.6.6 托管 supervisor 与本地桥接服务
│   │   ├── agent/             # 17 项桌面工具、Skills 扫描、记忆/提醒/白名单/视觉/隔离浏览器
│   │   ├── asr/               # SenseVoice ONNX 本地离线语音识别
│   │   └── ...                # Electron 主进程、窗口与快捷键冲突管理
│   ├── preload/               # 安全的 contextBridge IPC 暴露层
│   ├── renderer/
│   │   ├── views/             # Studio 三栏工作台与桌宠悬浮层视图
│   │   ├── utils/             # 60fps 离屏轨环/ASCII 转场引擎、SVG 图标库与斜杠指令
│   │   ├── engine/            # 桌宠物理状态机、抠图精灵渲染与麦克风采集
│   │   └── styles/            # 暖骨纸感 × 哑光炭黑视觉系统
│   └── shared/                # 共享 TypeScript 类型定义
├── plugins/
│   └── dragonpet-opencode-plugin/  # OpenCode 2.6.6 官方插件（人设注入、权限护栏、工具注册）
├── builtin-mods/origin-orb/   # MIT 开源内置极简基础宠
├── demo-video/                # 1080p 演示动画代码与离屏渲染脚本
├── scripts/                   # Agent 核心单测与 OpenCode 集成测试脚本
└── docs/                      # Mod 开发指南
```

---

## 开发、测试与打包

> 环境要求：**Node.js >= 20 LTS**（Windows 10/11）。

```bash
# 1. 安装依赖
npm install

# 2. 类型检查
npm run typecheck

# 3. 启动开发模式
npm run dev

# 4. 运行桌面 Agent 核心单元测试（6 组测试）
npm run test:agent

# 5. 运行 OpenCode 2.6.6 端到端集成测试
npm run test:opencode

# 6. 打包为免安装目录版（生成 release/win-unpacked/DragonPet-OpenCode.exe）
npm run pack
```

### 离线语音模型与外部 Mod 说明
- **SenseVoice 离线语音模型**：由于模型文件超过 GitHub 单文件 100 MB 限制，仓库不含 `resources/asr-models/`；请将 `sense-voice` 的 `model.int8.onnx` 与 `tokens.txt` 放置于 `resources/asr-models/sense-voice/` 后即可离线启用。
- **版权与素材隔离**：本仓库核心代码、图标与 `builtin-mods/origin-orb/` 采用 MIT 协议开源；第三方角色 Mod 存放于本地 `mods/` 目录（已加入 `.gitignore`），不随本仓库分发，详见 [docs/MODDING.md](./docs/MODDING.md)。

---

## License

[MIT](./LICENSE)
