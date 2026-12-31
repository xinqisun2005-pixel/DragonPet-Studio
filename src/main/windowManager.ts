import {
  app,
  BrowserWindow,
  Menu,
  nativeImage,
  screen,
  shell,
  Tray
} from 'electron';
import path from 'node:path';
import {
  AppConfig,
  BehaviorMode,
  DisplayWorkArea,
  LoadedMod
} from '../shared/types';

// Minimal 16x16 white-purple dragon badge PNG (Base64) fallback for system tray
const FALLBACK_TRAY_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAWElEQVR4nGNgGAWjgP6ASV8/AysxKQYGBv5z5/5/J9oF6IAJpwEMDFyMDAwv8RnAzMDAcICBAZ0M2AC0gE0G6ABy3UAWQPYE0QaQ6gWyDCAXDIQBAIg1E/0m8sU0AAAAAElFTkSuQmCC';

export function buildCategorizedBehaviorMenu(
  behaviors: LoadedMod['behaviors'],
  onTrigger: (id: string) => void
): Electron.MenuItemConstructorOptions[] {
  if (behaviors.length <= 14) {
    return behaviors.map((b) => ({
      label: b.label,
      click: () => onTrigger(b.id)
    }));
  }

  const byCategory = new Map<string, LoadedMod['behaviors']>();
  for (const b of behaviors) {
    const cat = b.category || '其他动作';
    const list = byCategory.get(cat) ?? [];
    list.push(b);
    byCategory.set(cat, list);
  }

  return Array.from(byCategory.entries()).map(([cat, list]) => ({
    label: `${cat} (${list.length})`,
    submenu: list.map((b) => ({
      label: b.label,
      click: () => onTrigger(b.id)
    }))
  }));
}

export interface WindowCallbacks {
  onSelectBehaviorMode: (mode: BehaviorMode) => void;
  onTriggerBehavior: (behaviorId: string) => void;
  onSelectMod: (modId: string) => void;
  onReloadMods: () => Promise<void>;
  onToggleAlwaysOnTop: () => void;
  onToggleClickThroughLock: () => void;
  onFocusChat: () => void;
  onOpenSettings: () => void;
}

export class WindowManager {
  private petWindow: BrowserWindow | null = null;
  private settingsWindow: BrowserWindow | null = null;
  private tray: Tray | null = null;
  private readonly preloadPath: string;
  private readonly rendererHtmlPath: string;
  private readonly devServerUrl = process.env.VITE_DEV_SERVER_URL;
  private readonly getModsDir: () => string;

  constructor(getModsDir: () => string) {
    this.getModsDir = getModsDir;
    this.preloadPath = path.join(__dirname, '..', 'preload', 'index.js');
    this.rendererHtmlPath = path.join(__dirname, '..', '..', 'dist', 'index.html');
  }

  getPetWindow(): BrowserWindow | null {
    return this.petWindow;
  }

  getSettingsWindow(): BrowserWindow | null {
    return this.settingsWindow;
  }

  createPetWindow(config: AppConfig): BrowserWindow {
    const primary = screen.getPrimaryDisplay().workArea;
    const winWidth = 440;
    const winHeight = 460;

    const defaultX = primary.x + primary.width - winWidth - 36;
    const defaultY = primary.y + primary.height - winHeight;

    const safeX =
      typeof config.windowX === 'number' && Number.isFinite(config.windowX)
        ? Math.round(config.windowX) || 0
        : defaultX;
    const safeY =
      typeof config.windowY === 'number' && Number.isFinite(config.windowY)
        ? Math.round(config.windowY) || 0
        : defaultY;

    const win = new BrowserWindow({
      width: winWidth,
      height: winHeight,
      x: safeX,
      y: safeY,
      transparent: true,
      frame: false,
      hasShadow: false,
      resizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      alwaysOnTop: config.alwaysOnTop,
      backgroundColor: '#00000000',
      webPreferences: {
        preload: this.preloadPath,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: false
      }
    });

    if (config.alwaysOnTop) {
      win.setAlwaysOnTop(true, process.platform === 'darwin' ? 'floating' : 'screen-saver');
    }

    if (process.platform === 'darwin') {
      win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    }

    if (config.clickThroughLocked) {
      win.setIgnoreMouseEvents(true, { forward: true });
    }

    if (this.devServerUrl) {
      void win.loadURL(this.devServerUrl);
    } else {
      void win.loadFile(this.rendererHtmlPath);
    }

    win.on('closed', () => {
      this.petWindow = null;
    });

    this.petWindow = win;
    return win;
  }

  openSettingsWindow(): void {
    if (this.settingsWindow && !this.settingsWindow.isDestroyed()) {
      this.settingsWindow.show();
      this.settingsWindow.focus();
      return;
    }

    const win = new BrowserWindow({
      width: 1140,
      height: 750,
      minWidth: 880,
      minHeight: 580,
      title: 'DragonPet Studio × OpenCode 2.6.6 — 桌面 AI 智能体工作台',
      autoHideMenuBar: true,
      backgroundColor: '#ffffff',
      webPreferences: {
        preload: this.preloadPath,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: false
      }
    });

    if (this.devServerUrl) {
      void win.loadURL(`${this.devServerUrl}?view=settings`);
    } else {
      void win.loadFile(this.rendererHtmlPath, { query: { view: 'settings' } });
    }

    win.on('closed', () => {
      this.settingsWindow = null;
    });

    this.settingsWindow = win;
  }

  createTray(
    config: AppConfig,
    mods: LoadedMod[],
    callbacks: WindowCallbacks
  ): void {
    if (this.tray) return;
    const iconFile = app.isPackaged
      ? path.join(process.resourcesPath, 'icon.png')
      : path.join(app.getAppPath(), 'build', 'icon.png');
    const loadedIcon = nativeImage.createFromPath(iconFile);
    const icon = loadedIcon.isEmpty()
      ? nativeImage.createFromDataURL(FALLBACK_TRAY_DATA_URL)
      : loadedIcon.resize({ width: 32, height: 32 });
    this.tray = new Tray(icon);
    this.tray.setToolTip('DragonPet 桌面宠物');
    this.tray.on('double-click', () => callbacks.onOpenSettings());
    this.updateTrayMenu(config, mods, callbacks);
  }

  updateTrayMenu(
    config: AppConfig,
    mods: LoadedMod[],
    callbacks: WindowCallbacks
  ): void {
    if (!this.tray) return;

    const activeMod = mods.find((m) => m.manifest.id === config.activeModId) ?? mods[0];
    const behaviorItems: Electron.MenuItemConstructorOptions[] =
      buildCategorizedBehaviorMenu(activeMod?.behaviors ?? [], callbacks.onTriggerBehavior);

    const modItems: Electron.MenuItemConstructorOptions[] = mods.map((m) => ({
      label: `${m.manifest.name}${m.isBuiltin ? ' (内置)' : ''}`,
      type: 'radio',
      checked: m.manifest.id === config.activeModId,
      click: () => callbacks.onSelectMod(m.manifest.id)
    }));

    const template: Electron.MenuItemConstructorOptions[] = [
      {
        label: '💬 打开对话输入框',
        click: () => callbacks.onFocusChat()
      },
      {
        label: '🎭 行为模式',
        submenu: [
          {
            label: '自主漫步 (Auto)',
            type: 'radio',
            checked: config.behaviorMode === 'auto',
            click: () => callbacks.onSelectBehaviorMode('auto')
          },
          {
            label: '原地待机 (Stay)',
            type: 'radio',
            checked: config.behaviorMode === 'stay',
            click: () => callbacks.onSelectBehaviorMode('stay')
          },
          {
            label: '乖乖打盹 (Sleep)',
            type: 'radio',
            checked: config.behaviorMode === 'sleep',
            click: () => callbacks.onSelectBehaviorMode('sleep')
          }
        ]
      },
      ...(behaviorItems.length > 0
        ? [
            {
              label: '✨ 触发预设动作',
              submenu: behaviorItems
            } satisfies Electron.MenuItemConstructorOptions
          ]
        : []),
      { type: 'separator' },
      {
        label: '🧩 切换角色 Mod',
        submenu: modItems.length > 0 ? modItems : [{ label: '暂无可用 Mod', enabled: false }]
      },
      {
        label: '📂 打开外部 Mods 文件夹',
        click: () => void shell.openPath(this.getModsDir())
      },
      {
        label: '🔄 重新扫描 Mods',
        click: () => void callbacks.onReloadMods()
      },
      { type: 'separator' },
      {
        label: '窗口置顶',
        type: 'checkbox',
        checked: config.alwaysOnTop,
        click: () => callbacks.onToggleAlwaysOnTop()
      },
      {
        label: '完全鼠标穿透（锁定防误触）',
        type: 'checkbox',
        checked: config.clickThroughLocked,
        click: () => callbacks.onToggleClickThroughLock()
      },
      {
        label: '⚙️ 设置与 AI 模型配置',
        click: () => callbacks.onOpenSettings()
      },
      { type: 'separator' },
      {
        label: '退出 DragonPet',
        click: () => app.quit()
      }
    ];

    this.tray.setContextMenu(Menu.buildFromTemplate(template));
  }

  getDisplayWorkAreas(): DisplayWorkArea[] {
    return screen.getAllDisplays().map((d) => ({
      id: d.id,
      bounds: d.bounds,
      workArea: d.workArea,
      scaleFactor: d.scaleFactor
    }));
  }

  getCurrentDisplayWorkArea(): DisplayWorkArea {
    const win = this.petWindow;
    if (!win || win.isDestroyed()) {
      const primary = screen.getPrimaryDisplay();
      return {
        id: primary.id,
        bounds: primary.bounds,
        workArea: primary.workArea,
        scaleFactor: primary.scaleFactor
      };
    }
    const [x, y, w, h] = win.getPosition().concat(win.getSize());
    const center = { x: Math.round(x + w / 2), y: Math.round(y + h / 2) };
    const display = screen.getDisplayNearestPoint(center);
    return {
      id: display.id,
      bounds: display.bounds,
      workArea: display.workArea,
      scaleFactor: display.scaleFactor
    };
  }
}
