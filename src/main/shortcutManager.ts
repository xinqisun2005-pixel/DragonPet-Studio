import {
  ShortcutActionId,
  ShortcutBindingConfig,
  ShortcutStatusItem
} from '../shared/types';

export interface ShortcutRegistrar {
  register: (accelerator: string, callback: () => void) => boolean;
  unregisterAll: () => void;
}

export const SHORTCUT_META: Array<{ action: ShortcutActionId; label: string }> = [
  { action: 'toggleChat', label: '唤出桌宠对话输入框' },
  { action: 'toggleVoice', label: '开始 / 结束麦克风语音识别' },
  { action: 'captureScreen', label: '一键全屏截取识错（带预览确认）' },
  { action: 'snipScreen', label: '交互式框选区域截图识错' },
  { action: 'clipboardAssist', label: '一键解读 / 翻译剪贴板内容' },
  { action: 'openSettings', label: '打开设置与 Agent 控制台' },
  { action: 'toggleTelemetry', label: '显示 / 隐藏悬浮 CPU 内存监测条' },
  { action: 'toggleClickThrough', label: '切换桌宠鼠标穿透锁定' }
];

const MODIFIER_CANONICAL: Record<string, string> = {
  ctrl: 'CommandOrControl',
  control: 'CommandOrControl',
  cmd: 'CommandOrControl',
  command: 'CommandOrControl',
  commandorcontrol: 'CommandOrControl',
  cmdorctrl: 'CommandOrControl',
  alt: 'Alt',
  option: 'Alt',
  shift: 'Shift',
  super: 'Super',
  meta: 'Super',
  win: 'Super'
};

/**
 * Known OS-reserved or ultra-high-conflict shortcuts across Windows/macOS/browsers/editors.
 */
const RESERVED_CONFLICTS: Record<string, string> = {
  'Alt+Space': '与 Windows 系统窗口菜单冲突',
  'Alt+F4': '与系统关闭窗口快捷键冲突',
  'Alt+Tab': '与系统切换窗口快捷键冲突',
  'Alt+Escape': '与系统窗口切换冲突',
  'CommandOrControl+Space': '与系统输入法切换快捷键冲突',
  'CommandOrControl+Alt+Delete': '系统保留安全快捷键',
  'CommandOrControl+Shift+Escape': '与 Windows 任务管理器冲突',
  'CommandOrControl+C': '与系统复制快捷键冲突',
  'CommandOrControl+V': '与系统粘贴快捷键冲突',
  'CommandOrControl+X': '与系统剪切快捷键冲突',
  'CommandOrControl+A': '与全选快捷键冲突',
  'CommandOrControl+Z': '与撤销快捷键冲突',
  'CommandOrControl+Y': '与重做快捷键冲突',
  'CommandOrControl+S': '与保存文件快捷键冲突',
  'CommandOrControl+F': '与页面查找快捷键冲突',
  'CommandOrControl+W': '与关闭标签页冲突',
  'CommandOrControl+Q': '与退出应用冲突',
  'CommandOrControl+T': '与浏览器新建标签页冲突',
  'CommandOrControl+N': '与新建窗口冲突',
  'CommandOrControl+R': '与刷新快捷键冲突',
  'CommandOrControl+P': '与打印/命令面板冲突',
  'CommandOrControl+Alt+A': '常见与 QQ / 微信截图快捷键冲突'
};

export function normalizeAccelerator(raw: string): string {
  const parts = raw
    .split('+')
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length === 0) return '';

  const modifiers: string[] = [];
  let key = '';

  for (const part of parts) {
    const canon = MODIFIER_CANONICAL[part.toLowerCase()];
    if (canon) {
      if (!modifiers.includes(canon)) modifiers.push(canon);
    } else {
      key = part.length === 1 ? part.toUpperCase() : part;
    }
  }

  const order = ['CommandOrControl', 'Alt', 'Shift', 'Super'];
  modifiers.sort((a, b) => order.indexOf(a) - order.indexOf(b));
  return key ? [...modifiers, key].join('+') : modifiers.join('+');
}

export function validateAccelerator(raw: string): {
  valid: boolean;
  normalized: string;
  reason?: string;
} {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { valid: true, normalized: '' };
  }

  const normalized = normalizeAccelerator(trimmed);
  const parts = normalized.split('+').filter(Boolean);
  const modifierSet = new Set(['CommandOrControl', 'Alt', 'Shift', 'Super']);
  const modifiers = parts.filter((p) => modifierSet.has(p));
  const keys = parts.filter((p) => !modifierSet.has(p));

  if (keys.length !== 1) {
    return {
      valid: false,
      normalized,
      reason: '必须包含 1 个主按键（例如 Alt+Shift+D）'
    };
  }

  const mainKey = keys[0];
  const isFunctionKey = /^F([1-9]|1[0-2])$/i.test(mainKey);
  if (modifiers.length === 0 && !isFunctionKey) {
    return {
      valid: false,
      normalized,
      reason: '全局快捷键必须搭配修饰键（如 Alt+Shift 或 Ctrl+Alt），避免影响正常打字'
    };
  }

  if (modifiers.length === 1 && modifiers[0] === 'Shift' && !isFunctionKey) {
    return {
      valid: false,
      normalized,
      reason: '不能仅使用 Shift+字母/数字作为全局快捷键，会干扰正常输入'
    };
  }

  if (RESERVED_CONFLICTS[normalized]) {
    return {
      valid: false,
      normalized,
      reason: RESERVED_CONFLICTS[normalized]
    };
  }

  return { valid: true, normalized };
}

export class GlobalShortcutManager {
  private readonly registrar: ShortcutRegistrar;
  private statuses: ShortcutStatusItem[] = [];

  constructor(registrar: ShortcutRegistrar) {
    this.registrar = registrar;
  }

  getStatuses(): ShortcutStatusItem[] {
    return [...this.statuses];
  }

  applyBindings(
    bindings: ShortcutBindingConfig,
    handlers: Record<ShortcutActionId, () => void>
  ): ShortcutStatusItem[] {
    this.registrar.unregisterAll();
    const seen = new Map<string, string>();
    const results: ShortcutStatusItem[] = [];

    for (const meta of SHORTCUT_META) {
      const raw = bindings[meta.action] ?? '';
      if (!raw.trim()) {
        results.push({
          action: meta.action,
          label: meta.label,
          accelerator: '',
          registered: false,
          conflict: false,
          message: '未设置（已禁用）'
        });
        continue;
      }

      const check = validateAccelerator(raw);
      if (!check.valid) {
        results.push({
          action: meta.action,
          label: meta.label,
          accelerator: check.normalized || raw,
          registered: false,
          conflict: true,
          message: `已拦截：${check.reason}`
        });
        continue;
      }

      const dupOwner = seen.get(check.normalized);
      if (dupOwner) {
        results.push({
          action: meta.action,
          label: meta.label,
          accelerator: check.normalized,
          registered: false,
          conflict: true,
          message: `与「${dupOwner}」重复，请修改`
        });
        continue;
      }
      seen.set(check.normalized, meta.label);

      let ok = false;
      try {
        ok = this.registrar.register(check.normalized, handlers[meta.action]);
      } catch {
        ok = false;
      }

      results.push({
        action: meta.action,
        label: meta.label,
        accelerator: check.normalized,
        registered: ok,
        conflict: !ok,
        message: ok
          ? '已注册生效'
          : '冲突：已被系统或其他运行中的软件占用，请换一个组合键'
      });
    }

    this.statuses = results;
    return this.getStatuses();
  }

  dispose(): void {
    this.registrar.unregisterAll();
  }
}
