import {
  app,
  clipboard,
  dialog,
  globalShortcut,
  ipcMain,
  Menu,
  Notification,
  protocol,
  shell
} from 'electron';
import path from 'node:path';
import {
  AgentDashboardPayload,
  AgentProactiveEvent,
  AgentStatusEvent,
  AppConfig,
  AttachedContextFile,
  BehaviorMode,
  ChatMessage,
  ConversationSession,
  LoadedMod,
  LocalModelEntry,
  MemoryCategory,
  PlatformInfo
} from '../shared/types';
import {
  analyzeImageWithVisionModel,
  compactConversationHistory,
  runAgentChat,
  runVisionChat
} from './agent/agentRunner';
import {
  BrowserAutomationManager,
  BrowserConfirmFn
} from './agent/browserAutomationManager';
import {
  isImageExtension,
  isLikelyBinaryExtension,
  openPathInVsCode
} from './agent/fileWorkspaceManager';
import { MemoryManager } from './agent/memoryManager';
import { ReminderManager } from './agent/reminderManager';
import { SkillManager } from './agent/skillManager';
import { SystemMonitor } from './agent/systemMonitor';
import { AgentToolRegistry } from './agent/toolRegistry';
import { probeAiEndpoint, transcribeAudio } from './aiService';
import { ConfigStore, DEFAULT_SHORTCUTS } from './config';
import { ConversationManager } from './conversationManager';
import { LocalAsrManager } from './localAsrManager';
import { LocalModelManager } from './localModelManager';
import { ModManager } from './modManager';
import { DesktopBridgeServer } from './opencode/desktopBridgeServer';
import { OpenCodeEngine } from './opencode/openCodeEngine';
import { ScreenCaptureManager, SnipRect } from './screenCaptureManager';
import { GlobalShortcutManager } from './shortcutManager';
import { buildCategorizedBehaviorMenu, WindowCallbacks, WindowManager } from './windowManager';

protocol.registerSchemesAsPrivileged([
  {
    scheme: 'pet-mod',
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true
    }
  }
]);

if (process.platform === 'linux') {
  app.commandLine.appendSwitch('enable-transparent-visuals');
}

const gotSingleLock = app.requestSingleInstanceLock();
if (!gotSingleLock) {
  app.quit();
}

const configStore = new ConfigStore();
const modManager = new ModManager();
const localModelManager = new LocalModelManager();
const localAsrManager = new LocalAsrManager();
const screenCaptureManager = new ScreenCaptureManager();
const browserAutomationManager = new BrowserAutomationManager(
  path.join(app.getPath('userData'), 'browser-automation')
);
const reminderManager = new ReminderManager(
  path.join(app.getPath('userData'), 'reminders.json')
);
const memoryManager = new MemoryManager(
  path.join(app.getPath('userData'), 'memories.json')
);
const skillManager = new SkillManager();
const conversationManager = new ConversationManager(
  path.join(app.getPath('userData'), 'conversations.json')
);
const systemMonitor = new SystemMonitor();
const toolRegistry = new AgentToolRegistry();
const shortcutManager = new GlobalShortcutManager({
  register: (acc, cb) => globalShortcut.register(acc, cb),
  unregisterAll: () => globalShortcut.unregisterAll()
});
const windowManager = new WindowManager(() =>
  modManager.getPrimaryExternalModsDir(configStore.get().customModsDir)
);

function getActiveMod(): LoadedMod | null {
  const cfg = configStore.get();
  return cachedMods.find((m) => m.manifest.id === cfg.activeModId) ?? cachedMods[0] ?? null;
}

function buildToolContext() {
  const config = configStore.get();
  return {
    config,
    reminderManager,
    systemMonitor,
    memoryManager,
    skillManager,
    desktopLaunchDrivers: {
      openExternalUrl: (url: string) => shell.openExternal(url),
      openLocalPath: (targetPath: string) => shell.openPath(targetPath)
    },
    readClipboardText: () => clipboard.readText(),
    browserManager: browserAutomationManager,
    confirmBrowserAction,
    captureScreenForTool: () =>
      screenCaptureManager.captureFullScreen(windowManager.getPetWindow()),
    analyzeImage: async (prompt: string, imageDataUrl: string) => {
      const res = await analyzeImageWithVisionModel({
        config,
        prompt,
        imageDataUrl,
        onStatus: (ev) => emitAgentStatus(ev)
      });
      return res.text;
    }
  };
}

function broadcastToRenderers(channel: string, payload: unknown): void {
  for (const win of [windowManager.getPetWindow(), windowManager.getSettingsWindow()]) {
    if (win && !win.isDestroyed()) {
      win.webContents.send(channel, payload);
    }
  }
}

const desktopBridge = new DesktopBridgeServer({
  getConfig: () => configStore.get(),
  getActiveMod: () => getActiveMod(),
  getToolContext: () => buildToolContext(),
  registry: toolRegistry,
  onToolTrace: (trace) => {
    // External native OpenCode traces (id starts with oc-) are recorded here;
    // DragonPet registry tools already recorded their own trace inside executeTool.
    if (trace.id.startsWith('oc-')) {
      toolRegistry.recordTrace(trace);
    }
  }
});

const openCodeEngine = new OpenCodeEngine({
  runtimeDir: path.join(app.getPath('userData'), 'opencode-runtime'),
  appRootDir: path.resolve(__dirname, '..', '..'),
  resourcesPath: process.resourcesPath,
  bridge: desktopBridge,
  skillManager,
  getConfig: () => configStore.get(),
  getActiveMod: () => getActiveMod(),
  onStatusChanged: (status) => {
    broadcastToRenderers('pet:opencode-status', status);
    broadcastAgentDashboard();
  },
  onPermissionAsked: (req) => {
    broadcastToRenderers('pet:permission-asked', req);
    broadcastAgentDashboard();
  },
  onPermissionReplied: (ev) => {
    broadcastToRenderers('pet:permission-replied', ev);
    broadcastAgentDashboard();
  },
  onAgentStatus: (ev) => {
    emitAgentStatus(ev);
  },
  onChatStream: (ev) => {
    broadcastToRenderers('pet:chat-stream', ev);
  }
});

function buildAgentDashboard(): AgentDashboardPayload {
  return {
    reminders: reminderManager.getAll(),
    traces: toolRegistry.getTraces(),
    memories: memoryManager.getAll(),
    skills: skillManager.getAll(),
    shortcutStatuses: shortcutManager.getStatuses(),
    systemSnapshot: systemMonitor.getSnapshot(),
    openCodeStatus: openCodeEngine.getStatus(),
    pendingPermissions: openCodeEngine.getPendingPermissions()
  };
}

function broadcastAgentDashboard(): void {
  const payload = buildAgentDashboard();
  for (const win of [windowManager.getPetWindow(), windowManager.getSettingsWindow()]) {
    if (win && !win.isDestroyed()) {
      win.webContents.send('pet:agent-dashboard-updated', payload);
    }
  }
}

function emitAgentStatus(event: AgentStatusEvent): void {
  broadcastToRenderers('pet:agent-status', event);
}

function emitAgentProactive(event: AgentProactiveEvent): void {
  const win = windowManager.getPetWindow();
  if (win && !win.isDestroyed()) {
    win.webContents.send('pet:agent-proactive', event);
  }
  if (Notification.isSupported()) {
    const title =
      event.source === 'pomodoro'
        ? '🍅 番茄钟结束啦'
        : event.source === 'reminder'
          ? '⏰ 桌宠定时提醒'
          : '🤖 桌宠主动关怀';
    new Notification({ title, body: event.text }).show();
  }
}

function triggerQuickPrompt(promptText: string): void {
  const win = windowManager.getPetWindow();
  if (win && !win.isDestroyed()) {
    win.setIgnoreMouseEvents(false);
    win.focus();
    win.webContents.send('pet:quick-prompt', promptText);
  }
}

reminderManager.setListeners({
  onChange: () => broadcastAgentDashboard(),
  onFire: (item) => {
    const config = configStore.get();
    const isPomodoro = item.kind === 'pomodoro';
    emitAgentProactive({
      id: `fire-${item.id}`,
      source: isPomodoro ? 'pomodoro' : 'reminder',
      text: isPomodoro
        ? `🍅 番茄钟时间到啦！「${item.title}」已完成，快起来活动一下喝口水吧~`
        : `⏰ 叮咚！你定的提醒时间到啦：${item.title}`,
      mood: 'happy',
      speakTts: config.agent?.ttsEnabled,
      timestamp: Date.now()
    });
  }
});

toolRegistry.setTracesListener(() => {
  broadcastAgentDashboard();
});

memoryManager.setChangeListener(() => {
  broadcastAgentDashboard();
});

skillManager.setChangeListener(() => {
  broadcastAgentDashboard();
});

async function rescanSkills(): Promise<void> {
  const cfg = configStore.get();
  await skillManager.scan(
    cfg.agent.skillsDirs ?? [],
    cfg.agent.disabledSkillIds ?? [],
    cfg.agent.activeWorkspaceDir
  );
}

function bringPetToFront(): Electron.BrowserWindow | null {
  const win = windowManager.getPetWindow();
  if (!win || win.isDestroyed()) return null;
  if (win.isMinimized()) win.restore();
  win.show();
  win.setIgnoreMouseEvents(false);
  win.focus();
  return win;
}

const confirmBrowserAction: BrowserConfirmFn = async ({
  action,
  url,
  hostname,
  detail
}) => {
  const owner = windowManager.getPetWindow() ?? windowManager.getSettingsWindow();
  const opts: Electron.MessageBoxOptions = {
    type: 'question',
    buttons: ['拒绝（安全优先）', '允许本次操作'],
    defaultId: 0,
    cancelId: 0,
    title: '🛡️ DragonPet 安全确认（非白名单域名）',
    message: `Agent 请求在隔离浏览器中执行：${action}`,
    detail: `目标域名：${hostname}\n完整地址：${url}\n操作详情：${detail}\n\n提示：该域名不在你的安全白名单中。确认安全后再允许。`
  };
  const res = owner
    ? await dialog.showMessageBox(owner, opts)
    : await dialog.showMessageBox(opts);
  return res.response === 1;
};

async function triggerScreenCaptureFlow(mode: 'fullscreen' | 'region'): Promise<void> {
  try {
    const petWin = windowManager.getPetWindow();
    const shot =
      mode === 'region'
        ? await screenCaptureManager.startRegionSnip(petWin)
        : await screenCaptureManager.captureFullScreen(petWin);
    if (!shot) return;
    const win = bringPetToFront();
    win?.webContents.send('pet:screen-captured', shot);
  } catch (err) {
    console.error('Screen capture failed:', err);
  }
}

function applyGlobalShortcuts(): void {
  const bindings = configStore.get().agent?.shortcuts ?? DEFAULT_SHORTCUTS;
  const callbacks = getCallbacks();
  shortcutManager.applyBindings(bindings, {
    toggleChat: () => {
      const win = bringPetToFront();
      win?.webContents.send('pet:focus-chat');
    },
    toggleVoice: () => {
      const win = bringPetToFront();
      win?.webContents.send('pet:toggle-voice');
    },
    captureScreen: () => {
      void triggerScreenCaptureFlow('fullscreen');
    },
    snipScreen: () => {
      void triggerScreenCaptureFlow('region');
    },
    clipboardAssist: () => {
      bringPetToFront();
      triggerQuickPrompt(
        '帮我看看我剪贴板里刚复制的内容：如果是代码报错请简要解释原因，如果是英文请翻译成中文，否则帮我一句话总结。'
      );
    },
    openSettings: () => {
      windowManager.openSettingsWindow();
    },
    toggleTelemetry: () => {
      const cur = configStore.get();
      const next = !(cur.agent?.showSystemOverlay !== false);
      void configStore
        .update({ agent: { ...cur.agent, showSystemOverlay: next } })
        .then(() => refreshMenusAndState());
    },
    toggleClickThrough: () => {
      void callbacks.onToggleClickThroughLock();
    }
  });
  broadcastAgentDashboard();
}

localModelManager.setStatusListener((status) => {
  const win = windowManager.getSettingsWindow();
  if (win && !win.isDestroyed()) {
    win.webContents.send('pet:local-server-status', status);
  }
});

let cachedMods: LoadedMod[] = [];

function toSafeInt(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  const rounded = Math.round(value);
  return Object.is(rounded, -0) ? 0 : rounded;
}

function broadcastState(): void {
  const config = configStore.get();
  const payload = { config, mods: cachedMods };
  for (const win of [windowManager.getPetWindow(), windowManager.getSettingsWindow()]) {
    if (win && !win.isDestroyed()) {
      win.webContents.send('pet:state-updated', payload);
    }
  }
}

function getCallbacks(): WindowCallbacks {
  return {
    onSelectBehaviorMode: async (mode: BehaviorMode) => {
      await configStore.update({ behaviorMode: mode });
      refreshMenusAndState();
    },
    onTriggerBehavior: (behaviorId: string) => {
      windowManager.getPetWindow()?.webContents.send('pet:trigger-behavior', behaviorId);
    },
    onSelectMod: async (modId: string) => {
      await configStore.update({ activeModId: modId });
      refreshMenusAndState();
    },
    onReloadMods: async () => {
      cachedMods = await modManager.scanMods(configStore.get().customModsDir);
      refreshMenusAndState();
    },
    onToggleAlwaysOnTop: async () => {
      const next = !configStore.get().alwaysOnTop;
      await configStore.update({ alwaysOnTop: next });
      const win = windowManager.getPetWindow();
      if (win && !win.isDestroyed()) {
        win.setAlwaysOnTop(
          next,
          process.platform === 'darwin' ? 'floating' : 'screen-saver'
        );
      }
      refreshMenusAndState();
    },
    onToggleClickThroughLock: async () => {
      const next = !configStore.get().clickThroughLocked;
      await configStore.update({ clickThroughLocked: next });
      const win = windowManager.getPetWindow();
      if (win && !win.isDestroyed()) {
        win.setIgnoreMouseEvents(next, { forward: true });
      }
      refreshMenusAndState();
    },
    onFocusChat: () => {
      const win = windowManager.getPetWindow();
      if (win && !win.isDestroyed()) {
        win.setIgnoreMouseEvents(false);
        win.focus();
        win.webContents.send('pet:focus-chat');
      }
    },
    onOpenSettings: () => {
      windowManager.openSettingsWindow();
    }
  };
}

function refreshMenusAndState(): void {
  windowManager.updateTrayMenu(configStore.get(), cachedMods, getCallbacks());
  broadcastState();
}

function registerIpcHandlers(): void {
  ipcMain.handle('pet:get-init-data', async () => {
    const config = configStore.get();
    const isWayland =
      process.platform === 'linux' &&
      Boolean(process.env.WAYLAND_DISPLAY || process.env.XDG_SESSION_TYPE === 'wayland');

    const platformInfo: PlatformInfo = {
      platform: process.platform,
      isWayland,
      modsDir: modManager.getPrimaryExternalModsDir(config.customModsDir),
      externalModsDirs: modManager.getExternalModsDirs(config.customModsDir)
    };

    return {
      config,
      mods: cachedMods,
      display: windowManager.getCurrentDisplayWorkArea(),
      platformInfo
    };
  });

  ipcMain.handle('pet:update-config', async (_event, patch: Partial<AppConfig>) => {
    const updated = await configStore.update(patch);
    const win = windowManager.getPetWindow();
    if (win && !win.isDestroyed()) {
      if (typeof patch.alwaysOnTop === 'boolean') {
        win.setAlwaysOnTop(
          updated.alwaysOnTop,
          process.platform === 'darwin' ? 'floating' : 'screen-saver'
        );
      }
      if (typeof patch.clickThroughLocked === 'boolean') {
        win.setIgnoreMouseEvents(updated.clickThroughLocked, { forward: true });
      }
    }
    if (patch.agent?.shortcuts) {
      applyGlobalShortcuts();
    }
    if (
      patch.agent?.skillsDirs ||
      patch.agent?.disabledSkillIds ||
      typeof patch.agent?.activeWorkspaceDir === 'string'
    ) {
      await rescanSkills();
    }
    void openCodeEngine.syncConfigIfNeeded();
    refreshMenusAndState();
    return updated;
  });

  ipcMain.handle('pet:reload-mods', async () => {
    cachedMods = await modManager.scanMods(configStore.get().customModsDir);
    const currentId = configStore.get().activeModId;
    if (!cachedMods.some((m) => m.manifest.id === currentId) && cachedMods[0]) {
      await configStore.update({ activeModId: cachedMods[0].manifest.id });
    }
    refreshMenusAndState();
    return cachedMods;
  });

  ipcMain.handle('pet:open-mods-folder', async () => {
    await modManager.ensureUserModsDir();
    return shell.openPath(
      modManager.getPrimaryExternalModsDir(configStore.get().customModsDir)
    );
  });

  ipcMain.handle('pet:pick-mods-folder', async () => {
    const owner = windowManager.getSettingsWindow() ?? windowManager.getPetWindow();
    const res = owner
      ? await dialog.showOpenDialog(owner, {
          title: '选择外部 Mods 文件夹',
          properties: ['openDirectory']
        })
      : await dialog.showOpenDialog({
          title: '选择外部 Mods 文件夹',
          properties: ['openDirectory']
        });
    if (res.canceled || !res.filePaths[0]) return null;
    const chosen = res.filePaths[0];
    await configStore.update({ customModsDir: chosen });
    cachedMods = await modManager.scanMods(chosen);
    refreshMenusAndState();
    return chosen;
  });

  ipcMain.handle('pet:open-settings', () => {
    windowManager.openSettingsWindow();
  });

  ipcMain.handle('pet:show-context-menu', () => {
    const win = windowManager.getPetWindow();
    if (!win || win.isDestroyed()) return;
    const config = configStore.get();
    const activeMod =
      cachedMods.find((m) => m.manifest.id === config.activeModId) ?? cachedMods[0];
    const callbacks = getCallbacks();

    const aiModelSubmenu: Electron.MenuItemConstructorOptions[] = [];
    const cloudProfiles = config.aiProfiles ?? [];
    const localEntries = config.localModels ?? [];
    for (const p of cloudProfiles) {
      aiModelSubmenu.push({
        label: `☁️ ${p.name} (${p.model})`,
        type: 'radio',
        checked:
          config.activeAiProfileId === p.id ||
          (config.ai.baseUrl === p.baseUrl && config.ai.model === p.model),
        click: async () => {
          const cur = configStore.get();
          await configStore.update({
            activeAiProfileId: p.id,
            activeLocalModelId: '',
            ai: {
              ...cur.ai,
              baseUrl: p.baseUrl,
              apiKey: p.apiKey,
              model: p.model,
              temperature: p.temperature ?? cur.ai.temperature,
              maxTokens: p.maxTokens ?? cur.ai.maxTokens,
              weakModelGuardrails: p.weakModelGuardrails ?? cur.ai.weakModelGuardrails
            }
          });
          refreshMenusAndState();
        }
      });
    }
    if (cloudProfiles.length > 0 && localEntries.length > 0) {
      aiModelSubmenu.push({ type: 'separator' });
    }
    for (const m of localEntries) {
      aiModelSubmenu.push({
        label: `💻 ${m.name} [${m.runtime}]`,
        type: 'radio',
        checked:
          config.activeLocalModelId === m.id ||
          (config.ai.baseUrl === m.baseUrl && config.ai.model === m.model),
        click: async () => {
          const cur = configStore.get();
          await configStore.update({
            activeAiProfileId: '',
            activeLocalModelId: m.id,
            ai: {
              ...cur.ai,
              baseUrl: m.baseUrl,
              apiKey: m.apiKey ?? '',
              model: m.model
            }
          });
          refreshMenusAndState();
        }
      });
    }
    if (aiModelSubmenu.length > 0) {
      aiModelSubmenu.push({ type: 'separator' });
    }
    aiModelSubmenu.push({
      label: '⚙️ 管理 / 新增更多模型预设...',
      click: () => callbacks.onOpenSettings()
    });

    const template: Electron.MenuItemConstructorOptions[] = [
      {
        label: '💬 对话输入',
        click: () => callbacks.onFocusChat()
      },
      {
        label: `🧠 切换 AI 模型 (${config.ai.model || '未设置'})`,
        submenu: aiModelSubmenu
      },
      {
        label: '🤖 Agent 快捷指令',
        submenu: [
          {
            label: '📸 全屏截屏识错（带预览确认）',
            click: () => void triggerScreenCaptureFlow('fullscreen')
          },
          {
            label: '✂️ 框选区域截图识错',
            click: () => void triggerScreenCaptureFlow('region')
          },
          {
            label: '📋 解读 / 翻译剪贴板内容',
            click: () =>
              triggerQuickPrompt(
                '帮我看看我剪贴板里刚复制的内容：如果是代码报错请简要解释原因，如果是英文请翻译成中文，否则帮我一句话总结。'
              )
          },
          {
            label: '💻 查看电脑当前状态',
            click: () => triggerQuickPrompt('帮我看看我电脑现在的 CPU 和内存占用情况怎么样？')
          },
          {
            label: '🍅 开启 25 分钟番茄钟',
            click: () => triggerQuickPrompt('帮我开启一个 25 分钟的番茄钟，到点提醒我休息。')
          },
          {
            label: '🌤️ 查询今日实时天气',
            click: () => triggerQuickPrompt('帮我查一下今天的实时天气怎么样？')
          }
        ]
      },
      {
        label: '🎭 行为模式',
        submenu: [
          {
            label: '自主漫步',
            type: 'radio',
            checked: config.behaviorMode === 'auto',
            click: () => callbacks.onSelectBehaviorMode('auto')
          },
          {
            label: '原地待机',
            type: 'radio',
            checked: config.behaviorMode === 'stay',
            click: () => callbacks.onSelectBehaviorMode('stay')
          },
          {
            label: '乖乖打盹',
            type: 'radio',
            checked: config.behaviorMode === 'sleep',
            click: () => callbacks.onSelectBehaviorMode('sleep')
          }
        ]
      },
      ...(activeMod?.behaviors.length
        ? [
            {
              label: '✨ 预设动作',
              submenu: buildCategorizedBehaviorMenu(
                activeMod.behaviors,
                callbacks.onTriggerBehavior
              )
            } satisfies Electron.MenuItemConstructorOptions
          ]
        : []),
      { type: 'separator' },
      {
        label: '⚙️ 设置与 Mod 管理',
        click: () => callbacks.onOpenSettings()
      },
      {
        label: '📂 打开外部 Mods 文件夹',
        click: () =>
          void shell.openPath(
            modManager.getPrimaryExternalModsDir(configStore.get().customModsDir)
          )
      },
      {
        label: '📊 显示悬浮状态监测条',
        type: 'checkbox',
        checked: config.agent?.showSystemOverlay !== false,
        click: async () => {
          const cur = configStore.get();
          const next = !(cur.agent?.showSystemOverlay !== false);
          await configStore.update({
            agent: { ...cur.agent, showSystemOverlay: next }
          });
          refreshMenusAndState();
        }
      },
      {
        label: config.clickThroughLocked ? '🔓 解除穿透锁定' : '🔒 开启完全穿透',
        click: () => callbacks.onToggleClickThroughLock()
      },
      { type: 'separator' },
      {
        label: '退出',
        click: () => app.quit()
      }
    ];

    const menu = Menu.buildFromTemplate(template);

    menu.popup({ window: win });
  });

  ipcMain.on('pet:set-ignore-mouse', (_event, ignore: boolean) => {
    const win = windowManager.getPetWindow();
    if (!win || win.isDestroyed()) return;
    if (configStore.get().clickThroughLocked) {
      win.setIgnoreMouseEvents(true, { forward: true });
      return;
    }
    const shouldIgnore = Boolean(ignore);
    win.setIgnoreMouseEvents(shouldIgnore, shouldIgnore ? { forward: true } : undefined);
  });

  ipcMain.on('pet:set-window-position', (_event, x: number, y: number) => {
    const win = windowManager.getPetWindow();
    if (!win || win.isDestroyed()) return;
    const ix = toSafeInt(x);
    const iy = toSafeInt(y);
    if (ix === null || iy === null) return;
    win.setPosition(ix, iy);
  });

  ipcMain.on('pet:save-window-position', (_event, x: number, y: number) => {
    const ix = toSafeInt(x);
    const iy = toSafeInt(y);
    if (ix === null || iy === null) return;
    void configStore.update({ windowX: ix, windowY: iy });
  });

  ipcMain.handle('pet:get-window-bounds', () => {
    const win = windowManager.getPetWindow();
    if (!win || win.isDestroyed()) {
      return { x: 0, y: 0, width: 440, height: 460 };
    }
    const [x, y] = win.getPosition();
    const [width, height] = win.getSize();
    return { x, y, width, height };
  });

  ipcMain.handle('pet:get-display-work-area', () => {
    return windowManager.getCurrentDisplayWorkArea();
  });

  ipcMain.handle(
    'pet:chat',
    async (
      _event,
      history: ChatMessage[],
      userText: string,
      attachedFilePaths?: string[],
      conversationId?: string
    ) => {
      const config = configStore.get();
      const activeMod = getActiveMod();
      if (!activeMod) {
        throw new Error('当前没有加载任何角色 Mod。');
      }

      if (config.agent.enabled && config.agent.engine !== 'legacy') {
        try {
          if (!openCodeEngine.getStatus().running) {
            await openCodeEngine.start();
          }
          if (openCodeEngine.getStatus().running) {
            return await openCodeEngine.chat({
              conversationId,
              history,
              userText,
              attachedFilePaths
            });
          }
        } catch (err) {
          console.error('OpenCode engine chat error, checking fallback:', err);
          // Re-throw clear user-facing errors from OpenCode (like auth/API/permission rejected)
          const msg = err instanceof Error ? err.message : String(err);
          if (!/未找到 opencode\.exe|启动超时/i.test(msg)) {
            throw err;
          }
        }
      }

      return runAgentChat({
        config,
        mod: activeMod,
        history,
        userText,
        attachedFilePaths,
        registry: toolRegistry,
        toolCtx: buildToolContext(),
        onStatus: (ev) => emitAgentStatus(ev)
      });
    }
  );

  ipcMain.handle('pet:get-opencode-status', () => {
    return openCodeEngine.getStatus();
  });

  ipcMain.handle('pet:restart-opencode', async () => {
    return openCodeEngine.start();
  });

  ipcMain.handle(
    'pet:reply-permission',
    async (
      _event,
      sessionID: string,
      requestID: string,
      decision: 'once' | 'always' | 'reject',
      message?: string
    ) => {
      await openCodeEngine.replyPermission(sessionID, requestID, decision, message);
    }
  );

  ipcMain.handle(
    'pet:chat-with-image',
    async (_event, history: ChatMessage[], userText: string, imageDataUrl: string) => {
      const config = configStore.get();
      const activeMod =
        cachedMods.find((m) => m.manifest.id === config.activeModId) ?? cachedMods[0];
      if (!activeMod) {
        throw new Error('当前没有加载任何角色 Mod。');
      }
      return runVisionChat({
        config,
        mod: activeMod,
        history,
        userText,
        imageDataUrl,
        onStatus: (ev) => emitAgentStatus(ev)
      });
    }
  );

  ipcMain.handle('pet:capture-full-screen', async () => {
    return screenCaptureManager.captureFullScreen(windowManager.getPetWindow());
  });

  ipcMain.handle('pet:start-region-snip', async () => {
    return screenCaptureManager.startRegionSnip(windowManager.getPetWindow());
  });

  ipcMain.on('pet:submit-snip-rect', (_event, rect: SnipRect | null) => {
    screenCaptureManager.resolveSnip(rect);
  });

  ipcMain.handle('pet:get-local-asr-status', () => {
    return localAsrManager.getStatus();
  });

  ipcMain.handle('pet:pick-drafts-dir', async () => {
    const owner = windowManager.getSettingsWindow() ?? windowManager.getPetWindow();
    const opts: Electron.OpenDialogOptions = {
      title: '选择 Agent 专属草稿目录（永不覆盖原文件）',
      properties: ['openDirectory']
    };
    const res = owner
      ? await dialog.showOpenDialog(owner, opts)
      : await dialog.showOpenDialog(opts);
    if (res.canceled || !res.filePaths[0]) return null;
    return res.filePaths[0];
  });

  ipcMain.handle('pet:open-drafts-folder', async () => {
    const dir = configStore.get().agent.draftsDir;
    const fsPromises = await import('node:fs/promises');
    await fsPromises.mkdir(dir, { recursive: true });
    return shell.openPath(dir);
  });

  ipcMain.handle('pet:pick-workspace-dir', async () => {
    const owner = windowManager.getPetWindow() ?? windowManager.getSettingsWindow();
    const opts: Electron.OpenDialogOptions = {
      title: '选择当前工作区文件夹（用于代码读取与报错 .md 报告输出）',
      properties: ['openDirectory']
    };
    const res = owner
      ? await dialog.showOpenDialog(owner, opts)
      : await dialog.showOpenDialog(opts);
    if (res.canceled || !res.filePaths[0]) return null;
    const chosen = res.filePaths[0];
    const cur = configStore.get();
    const nextAllowed = Array.from(
      new Set([...(cur.agent.allowedSearchDirs ?? []), chosen])
    );
    await configStore.update({
      agent: {
        ...cur.agent,
        activeWorkspaceDir: chosen,
        allowedSearchDirs: nextAllowed
      }
    });
    refreshMenusAndState();
    return chosen;
  });

  ipcMain.handle('pet:pick-context-files', async () => {
    const owner = windowManager.getPetWindow() ?? windowManager.getSettingsWindow();
    const opts: Electron.OpenDialogOptions = {
      title: '选择要附加到本次对话的文件（代码 / Markdown / 文本 / 截图）',
      properties: ['openFile', 'multiSelections']
    };
    const res = owner
      ? await dialog.showOpenDialog(owner, opts)
      : await dialog.showOpenDialog(opts);
    if (res.canceled || res.filePaths.length === 0) return [];

    const fsPromises = await import('node:fs/promises');
    const items: AttachedContextFile[] = [];
    for (const filePath of res.filePaths.slice(0, 4)) {
      const stat = await fsPromises.stat(filePath).catch(() => null);
      const kind: AttachedContextFile['kind'] = isImageExtension(filePath)
        ? 'image'
        : isLikelyBinaryExtension(filePath)
          ? 'binary'
          : 'text';
      items.push({
        id: `att-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
        name: path.basename(filePath),
        path: filePath,
        kind,
        sizeBytes: stat?.size
      });
    }
    return items;
  });

  ipcMain.handle('pet:read-clipboard-preview', async () => {
    return (await clipboard.readText()).trim().slice(0, 1600);
  });

  ipcMain.handle('pet:open-file-in-vscode', async (_event, targetPath: string) => {
    const res = await openPathInVsCode(targetPath, {
      openExternalUrl: (url) => shell.openExternal(url),
      openLocalPath: (p) => shell.openPath(p)
    });
    return { ok: res.ok, error: res.error };
  });

  ipcMain.handle('pet:open-path-in-explorer', async (_event, targetPath: string) => {
    shell.showItemInFolder(targetPath);
  });

  ipcMain.handle('pet:close-automation-browser', async () => {
    await browserAutomationManager.close();
  });

  ipcMain.handle('pet:list-skills', () => {
    return skillManager.getAll();
  });

  ipcMain.handle('pet:reload-skills', async () => {
    await rescanSkills();
    return skillManager.getAll();
  });

  ipcMain.handle('pet:pick-skills-dir', async () => {
    const owner = windowManager.getSettingsWindow() ?? windowManager.getPetWindow();
    const opts: Electron.OpenDialogOptions = {
      title: '选择自定义 Skills 技能文件夹（支持任意目录，自动识别 SKILL.md）',
      properties: ['openDirectory']
    };
    const res = owner
      ? await dialog.showOpenDialog(owner, opts)
      : await dialog.showOpenDialog(opts);
    if (res.canceled || !res.filePaths[0]) return null;
    const chosen = res.filePaths[0];
    const cur = configStore.get();
    const nextDirs = Array.from(new Set([...(cur.agent.skillsDirs ?? []), chosen]));
    await configStore.update({
      agent: { ...cur.agent, skillsDirs: nextDirs }
    });
    await rescanSkills();
    refreshMenusAndState();
    return chosen;
  });

  ipcMain.handle('pet:toggle-skill', async (_event, skillId: string, enabled: boolean) => {
    const cur = configStore.get();
    const set = new Set((cur.agent.disabledSkillIds ?? []).map((s) => s.toLowerCase()));
    if (enabled) set.delete(skillId.toLowerCase());
    else set.add(skillId.toLowerCase());
    await configStore.update({
      agent: { ...cur.agent, disabledSkillIds: Array.from(set) }
    });
    await rescanSkills();
    refreshMenusAndState();
    return skillManager.getAll();
  });

  ipcMain.handle('pet:list-conversations', () => {
    return conversationManager.getAll();
  });

  ipcMain.handle('pet:save-conversation', async (_event, session: ConversationSession) => {
    return conversationManager.upsert(session);
  });

  ipcMain.handle('pet:delete-conversation', async (_event, sessionId: string) => {
    return conversationManager.remove(sessionId);
  });

  ipcMain.handle('pet:compact-history', async (_event, history: ChatMessage[]) => {
    return compactConversationHistory(configStore.get(), history);
  });

  ipcMain.handle('pet:get-agent-dashboard', () => {
    return buildAgentDashboard();
  });

  ipcMain.handle('pet:get-system-snapshot', () => {
    return systemMonitor.getSnapshot();
  });

  ipcMain.handle('pet:cancel-reminder', async (_event, reminderId: string) => {
    const res = await reminderManager.cancelReminder(reminderId);
    return Boolean(res);
  });

  ipcMain.handle('pet:clear-agent-traces', () => {
    toolRegistry.clearTraces();
  });

  ipcMain.handle(
    'pet:add-memory',
    async (_event, content: string, category: MemoryCategory, importance = 3) => {
      return memoryManager.saveMemory({ content, category, importance });
    }
  );

  ipcMain.handle('pet:delete-memory', async (_event, memoryId: string) => {
    const removed = await memoryManager.deleteMemory(memoryId);
    return Boolean(removed);
  });

  ipcMain.handle('pet:clear-memories', async () => {
    await memoryManager.clearAll();
  });

  ipcMain.handle('pet:pick-whitelist-app', async () => {
    const owner = windowManager.getSettingsWindow() ?? windowManager.getPetWindow();
    const opts: Electron.OpenDialogOptions = {
      title: '选择要加入白名单的本地程序或快捷方式',
      properties: ['openFile'],
      filters:
        process.platform === 'win32'
          ? [
              { name: '可执行程序/快捷方式', extensions: ['exe', 'lnk', 'bat', 'cmd'] },
              { name: '所有文件', extensions: ['*'] }
            ]
          : [{ name: '应用程序', extensions: ['*'] }]
    };
    const res = owner
      ? await dialog.showOpenDialog(owner, opts)
      : await dialog.showOpenDialog(opts);
    if (res.canceled || !res.filePaths[0]) return null;
    return res.filePaths[0];
  });

  ipcMain.handle('pet:pick-search-dir', async () => {
    const owner = windowManager.getSettingsWindow() ?? windowManager.getPetWindow();
    const opts: Electron.OpenDialogOptions = {
      title: '选择允许 Agent 只读搜索文件的目录',
      properties: ['openDirectory']
    };
    const res = owner
      ? await dialog.showOpenDialog(owner, opts)
      : await dialog.showOpenDialog(opts);
    if (res.canceled || !res.filePaths[0]) return null;
    return res.filePaths[0];
  });

  ipcMain.handle('pet:get-shortcut-statuses', () => {
    return shortcutManager.getStatuses();
  });

  ipcMain.handle('pet:reset-default-shortcuts', async () => {
    const cur = configStore.get();
    const updated = await configStore.update({
      agent: { ...cur.agent, shortcuts: { ...DEFAULT_SHORTCUTS } }
    });
    applyGlobalShortcuts();
    refreshMenusAndState();
    return updated;
  });

  ipcMain.handle(
    'pet:transcribe-audio',
    async (_event, audioBuffer: ArrayBuffer, mimeType: string) => {
      const config = configStore.get();
      if (!config.asr.enabled) {
        throw new Error('语音识别未启用。');
      }
      if (config.asr.provider !== 'whisper-api') {
        return localAsrManager.transcribeWav(audioBuffer);
      }
      return transcribeAudio(config, audioBuffer, mimeType);
    }
  );

  ipcMain.handle(
    'pet:test-ai-connection',
    async (_event, baseUrl: string, apiKey?: string) => {
      return probeAiEndpoint(baseUrl, apiKey);
    }
  );

  ipcMain.handle('pet:probe-local-services', async () => {
    return localModelManager.probeCommonPorts();
  });

  ipcMain.handle('pet:scan-local-models-dir', async () => {
    const owner = windowManager.getSettingsWindow() ?? windowManager.getPetWindow();
    const res = owner
      ? await dialog.showOpenDialog(owner, {
          title: '选择本地大模型所在文件夹（自动识别 GGUF 与启动器）',
          properties: ['openDirectory']
        })
      : await dialog.showOpenDialog({
          title: '选择本地大模型所在文件夹（自动识别 GGUF 与启动器）',
          properties: ['openDirectory']
        });
    if (res.canceled || !res.filePaths[0]) return [];
    return localModelManager.scanDirectory(res.filePaths[0]);
  });

  ipcMain.handle('pet:pick-local-file', async (_event, kind: 'model' | 'runner') => {
    const owner = windowManager.getSettingsWindow() ?? windowManager.getPetWindow();
    const filters =
      kind === 'model'
        ? [{ name: 'GGUF 模型文件', extensions: ['gguf'] }, { name: '所有文件', extensions: ['*'] }]
        : [{ name: '可执行程序', extensions: ['exe', 'bat', 'cmd', 'sh', '*'] }];
    const opts: Electron.OpenDialogOptions = {
      title: kind === 'model' ? '选择本地模型文件 (.gguf)' : '选择本地推理启动器 (.exe)',
      properties: ['openFile'],
      filters
    };
    const res = owner
      ? await dialog.showOpenDialog(owner, opts)
      : await dialog.showOpenDialog(opts);
    if (res.canceled || !res.filePaths[0]) return null;
    return res.filePaths[0];
  });

  ipcMain.handle('pet:start-local-model', async (_event, entry: LocalModelEntry) => {
    return localModelManager.startServer(entry);
  });

  ipcMain.handle('pet:stop-local-model', async () => {
    return localModelManager.stopServer();
  });

  ipcMain.handle('pet:get-local-server-status', () => {
    return localModelManager.getStatus();
  });
}

process.on('uncaughtException', (err) => {
  console.error('Unhandled main process error:', err);
});

app.on('second-instance', () => {
  const win = windowManager.getPetWindow();
  if (win) {
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  }
});

app.whenReady().then(async () => {
  modManager.registerProtocol();
  const config = await configStore.load();
  await reminderManager.load();
  await memoryManager.load();
  await conversationManager.load();
  await rescanSkills();
  reminderManager.start();
  systemMonitor.startProactiveLoop(
    () => configStore.get(),
    (event) => emitAgentProactive(event)
  );
  cachedMods = await modManager.scanMods(config.customModsDir);

  if (!cachedMods.some((m) => m.manifest.id === config.activeModId) && cachedMods[0]) {
    await configStore.update({ activeModId: cachedMods[0].manifest.id });
  }

  registerIpcHandlers();
  windowManager.createPetWindow(configStore.get());
  windowManager.createTray(configStore.get(), cachedMods, getCallbacks());
  applyGlobalShortcuts();

  // Boot OpenCode 2.6.6 Agent core in background without delaying pet window startup
  if (configStore.get().agent.engine !== 'legacy') {
    void openCodeEngine.start().catch((err) => {
      console.error('OpenCode startup failed:', err);
    });
  }
});

let isStoppingLocalOnQuit = false;
app.on('before-quit', (ev) => {
  shortcutManager.dispose();
  reminderManager.stop();
  systemMonitor.stop();
  void browserAutomationManager.close();
  void openCodeEngine.stop();
  void desktopBridge.stop();
  const st = localModelManager.getStatus();
  if (!isStoppingLocalOnQuit && (st.running || st.starting || st.pid !== null)) {
    ev.preventDefault();
    isStoppingLocalOnQuit = true;
    void localModelManager.stopServer().finally(() => {
      app.quit();
    });
  }
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

app.on('activate', () => {
  if (!windowManager.getPetWindow()) {
    windowManager.createPetWindow(configStore.get());
  }
});
