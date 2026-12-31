# DragonPet 自定义 Mod 制作指南

DragonPet 原生支持用户免编译“打 Mod”。只需按约定放入图片和 JSON 配置，即可更换外观形象、人设语气、语音口癖与预设动作。

## 1. 放置位置

打开桌宠设置窗口（或右键系统托盘）→ 点击 **「打开自定义 Mods 文件夹」**，将你的 Mod 文件夹放入其中，然后点击 **「重新扫描 Mods」** 即可热加载。

> 如果你的 Mod `id` 与内置 Mod 相同（例如 `gpt-dragon-girl`），外部 Mod 会自动覆盖内置 Mod，方便直接魔改默认白龙娘！

## 2. 支持的两种 Mod 格式

### 格式 A：标准 DragonPet Mod（自定义或极简包）

```text
my-dragon-mod/
├── manifest.json       # 必填：Mod 基本信息与画布尺寸
├── character.json      # 必填：动作序列帧或网格雪碧图配置
├── persona.json        # 必填：AI 人设、问候语、随机台词、情绪映射
├── behaviors.json      # 可选：用户手动触发的预设行为按钮
└── assets/             # 动画图片素材（PNG / JPG / WebP / GIF）
```

### 格式 B：兼容 `hunmer/aboutme-pets` 角色包（零修改直接导入）

你可以直接将 [hunmer/aboutme-pets](https://github.com/hunmer/aboutme-pets) 仓库里的任意角色目录（如 `claude`、`gemini`、`qwen`、`glm`、`grok`、`kimi`、`dsh1`、`gpt`）整个复制到 `mods/` 中并点击重新扫描即可加载：
* 自动读取 `manifest.json`、`actions.json`、`spritesheet/*.webp` 与 `audio/*.m4a`。
* 可选额外放入 `persona.json` 覆盖角色 AI 人设，以及 `dragonpet.json` 自定义显示名称与说明。

> 注意：引用 `aboutme-pets` / `crosspet` 的素材需遵循 **CC BY-NC-SA 4.0** 非商业署名共享协议。

## 3. 字段说明

### `manifest.json`
```json
{
  "id": "my-dragon-mod",
  "name": "我的自定义龙娘",
  "version": "1.0.0",
  "author": "YourName",
  "description": "自定义角色介绍",
  "renderType": "sprites",
  "width": 230,
  "height": 230
}
```

### `character.json`
* 支持状态：`idle`（必填）、`walk`、`dragged`（被鼠标拎起）、`falling`（松手下落）、`land`、`pat`（点击/摸头）、`sleep`、`talk`。
* **免 PS 绿幕抠图**：如果你只有带纯色背景的图片，可开启 `chromaKey`：
```json
{
  "defaultFacing": "right",
  "chromaKey": {
    "enabled": true,
    "color": "#00FF00",
    "tolerance": 75,
    "feather": 35
  },
  "animations": {
    "idle": { "frames": ["assets/idle.png"], "fps": 2, "loop": true }
  }
}
```

### `persona.json`
定义角色的 AI 提示词 `systemPrompt`、随机气泡 `randomLines`、被拎起台词 `dragLines`、摸头台词 `patLines` 以及回复情绪标签映射 `moodMap`。

### `behaviors.json`
配置右键菜单和悬浮「🎭 动作」菜单里的预设动作，每个条目可指定 `id`、`label`、`state`（或 `custom` + `customAnimKey`）、持续时间 `durationMs` 和台词 `line`。
