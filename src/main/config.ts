import { app } from 'electron';
import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  AIModelProfile,
  AppConfig,
  ShortcutBindingConfig,
  WhitelistEntry
} from '../shared/types';

export const CURRENT_CONFIG_VERSION = 11;

export const DEFAULT_SHORTCUTS: ShortcutBindingConfig = {
  toggleChat: 'Alt+Shift+D',
  toggleVoice: 'Alt+Shift+V',
  captureScreen: 'Alt+Shift+P',
  snipScreen: 'Alt+Shift+X',
  clipboardAssist: 'Alt+Shift+C',
  openSettings: 'Alt+Shift+S',
  toggleTelemetry: 'Alt+Shift+M',
  toggleClickThrough: 'Alt+Shift+L'
};

export function createDefaultWhitelist(): WhitelistEntry[] {
  const isWin = process.platform === 'win32';
  const isMac = process.platform === 'darwin';
  return [
    {
      id: 'wl-notepad',
      name: '记事本',
      aliases: ['notepad', '文本编辑器'],
      kind: 'app',
      target: isWin ? 'notepad.exe' : isMac ? 'TextEdit' : 'gedit',
      enabled: true
    },
    {
      id: 'wl-calc',
      name: '计算器',
      aliases: ['calc', 'calculator'],
      kind: 'app',
      target: isWin ? 'calc.exe' : isMac ? 'Calculator' : 'gnome-calculator',
      enabled: true
    },
    {
      id: 'wl-explorer',
      name: '文件资源管理器',
      aliases: ['explorer', '文件夹', '我的电脑'],
      kind: 'app',
      target: isWin ? 'explorer.exe' : isMac ? 'Finder' : 'xdg-open',
      enabled: true
    },
    {
      id: 'wl-vscode',
      name: 'VS Code',
      aliases: ['vscode', 'code', '代码编辑器'],
      kind: 'app',
      target: 'code',
      enabled: true
    },
    {
      id: 'wl-github',
      name: 'GitHub',
      aliases: ['代码托管', 'gh'],
      kind: 'url',
      target: 'https://github.com',
      enabled: true
    },
    {
      id: 'wl-bilibili',
      name: 'B站',
      aliases: ['bilibili', '哔哩哔哩'],
      kind: 'url',
      target: 'https://www.bilibili.com',
      enabled: true
    },
    {
      id: 'wl-baidu',
      name: '百度',
      aliases: ['baidu', '搜索'],
      kind: 'url',
      target: 'https://www.baidu.com',
      enabled: true
    }
  ];
}

export function createDefaultSearchDirs(): string[] {
  const home = os.homedir();
  return [path.join(home, 'Desktop'), path.join(home, 'Documents')];
}

export function createDefaultDraftsDir(): string {
  return path.join(os.homedir(), 'Documents', 'DragonPet-Drafts');
}

export function createDefaultSkillsDirs(): string[] {
  const candidates = [
    'D:\\agent\\skills',
    path.join(os.homedir(), '.agent', 'skills'),
    path.join(os.homedir(), 'Documents', 'DragonPet-Skills')
  ];
  const existing = candidates.filter((p) => existsSync(p));
  return existing.length > 0 ? existing : [path.join(os.homedir(), 'Documents', 'DragonPet-Skills')];
}

export const DEFAULT_CONFIG: AppConfig = {
  configVersion: CURRENT_CONFIG_VERSION,
  activeModId: 'origin-orb',
  customModsDir: '',
  alwaysOnTop: true,
  clickThroughLocked: false,
  behaviorMode: 'auto',
  scale: 1,
  autoChatterEnabled: true,
  autoChatterIntervalSec: 45,
  ai: {
    baseUrl: 'https://api.deepseek.com/v1',
    apiKey: '',
    model: 'deepseek-flash',
    temperature: 0.7,
    maxTokens: 320,
    historyTurns: 8,
    weakModelGuardrails: true
  },
  aiProfiles: [],
  activeAiProfileId: '',
  asr: {
    enabled: true,
    provider: 'local-offline',
    baseUrl: 'https://api.openai.com/v1',
    apiKey: '',
    model: 'whisper-1',
    language: 'zh'
  },
  agent: {
    enabled: true,
    engine: 'opencode',
    securityMode: 'workspace-approval',
    toolCallingMode: 'auto',
    maxToolSteps: 4,
    ttsEnabled: false,
    showSystemOverlay: true,
    defaultCity: '北京',
    tools: {
      reminders: true,
      systemMonitor: true,
      clipboard: true,
      webInfo: true,
      memory: true,
      desktopAction: true,
      screenVision: true,
      fileWorkspace: true,
      browserAutomation: true,
      skills: true
    },
    proactiveCare: {
      enabled: true,
      checkIntervalSec: 120,
      cpuThresholdPercent: 88,
      memoryThresholdPercent: 88,
      lateNightHour: 23,
      cooldownMinutes: 20
    },
    appWhitelist: createDefaultWhitelist(),
    allowedSearchDirs: createDefaultSearchDirs(),
    activeWorkspaceDir: '',
    draftsDir: createDefaultDraftsDir(),
    skillsDirs: createDefaultSkillsDirs(),
    disabledSkillIds: [],
    browserEngine: 'edge',
    shortcuts: { ...DEFAULT_SHORTCUTS }
  },
  localModels: [],
  activeLocalModelId: ''
};

export class ConfigStore {
  private readonly filePath: string;
  private current: AppConfig = structuredClone(DEFAULT_CONFIG);

  constructor() {
    this.filePath = path.join(app.getPath('userData'), 'config.json');
  }

  async load(): Promise<AppConfig> {
    try {
      const raw = (await fs.readFile(this.filePath, 'utf-8')).replace(/^\uFEFF/, '');
      const parsed = JSON.parse(raw) as Partial<AppConfig>;
      const mergedAi = { ...DEFAULT_CONFIG.ai, ...(parsed.ai ?? {}) };
      let aiProfiles: AIModelProfile[] = Array.isArray(parsed.aiProfiles)
        ? parsed.aiProfiles
        : [];
      let activeAiProfileId = parsed.activeAiProfileId ?? '';

      // Auto-preserve an existing configured cloud API as the first saved profile on upgrade
      const isCloudUrl =
        Boolean(mergedAi.baseUrl) &&
        !/127\.0\.0\.1|localhost|::1|0\.0\.0\.0/i.test(mergedAi.baseUrl);
      if (aiProfiles.length === 0 && isCloudUrl && mergedAi.apiKey.trim()) {
        const autoProfile: AIModelProfile = {
          id: 'profile-initial-cloud',
          name: mergedAi.model || '云端模型',
          baseUrl: mergedAi.baseUrl,
          apiKey: mergedAi.apiKey,
          model: mergedAi.model,
          temperature: mergedAi.temperature,
          maxTokens: mergedAi.maxTokens,
          weakModelGuardrails: mergedAi.weakModelGuardrails
        };
        aiProfiles = [autoProfile];
        activeAiProfileId = autoProfile.id;
      }

      this.current = {
        ...DEFAULT_CONFIG,
        ...parsed,
        configVersion: CURRENT_CONFIG_VERSION,
        ai: mergedAi,
        aiProfiles,
        activeAiProfileId,
        asr: {
          ...DEFAULT_CONFIG.asr,
          ...(parsed.asr ?? {}),
          provider:
            parsed.asr?.provider === 'whisper-api' ? 'whisper-api' : 'local-offline'
        },
        agent: {
          ...DEFAULT_CONFIG.agent,
          ...(parsed.agent ?? {}),
          engine: parsed.agent?.engine === 'legacy' ? 'legacy' : 'opencode',
          securityMode:
            parsed.agent?.securityMode === 'conservative-draft'
              ? 'conservative-draft'
              : 'workspace-approval',
          tools: { ...DEFAULT_CONFIG.agent.tools, ...(parsed.agent?.tools ?? {}) },
          proactiveCare: {
            ...DEFAULT_CONFIG.agent.proactiveCare,
            ...(parsed.agent?.proactiveCare ?? {})
          },
          appWhitelist: Array.isArray(parsed.agent?.appWhitelist)
            ? parsed.agent.appWhitelist
            : createDefaultWhitelist(),
          allowedSearchDirs: Array.isArray(parsed.agent?.allowedSearchDirs)
            ? parsed.agent.allowedSearchDirs
            : createDefaultSearchDirs(),
          activeWorkspaceDir: parsed.agent?.activeWorkspaceDir?.trim() || '',
          draftsDir: parsed.agent?.draftsDir?.trim() || createDefaultDraftsDir(),
          skillsDirs: Array.isArray(parsed.agent?.skillsDirs)
            ? parsed.agent.skillsDirs
            : createDefaultSkillsDirs(),
          disabledSkillIds: Array.isArray(parsed.agent?.disabledSkillIds)
            ? parsed.agent.disabledSkillIds
            : [],
          browserEngine:
            parsed.agent?.browserEngine === 'chrome' ? 'chrome' : 'edge',
          shortcuts: {
            ...DEFAULT_SHORTCUTS,
            ...(parsed.agent?.shortcuts ?? {})
          }
        },
        localModels: Array.isArray(parsed.localModels) ? parsed.localModels : [],
        activeLocalModelId: parsed.activeLocalModelId ?? ''
      };
      if (!parsed.configVersion || parsed.configVersion < CURRENT_CONFIG_VERSION) {
        await this.save(this.current);
      }
    } catch {
      this.current = structuredClone(DEFAULT_CONFIG);
      await this.save(this.current);
    }
    return this.current;
  }

  get(): AppConfig {
    return this.current;
  }

  async update(patch: Partial<AppConfig>): Promise<AppConfig> {
    this.current = {
      ...this.current,
      ...patch,
      ai: patch.ai ? { ...this.current.ai, ...patch.ai } : this.current.ai,
      aiProfiles: Array.isArray(patch.aiProfiles)
        ? patch.aiProfiles
        : this.current.aiProfiles,
      activeAiProfileId:
        typeof patch.activeAiProfileId === 'string'
          ? patch.activeAiProfileId
          : this.current.activeAiProfileId,
      asr: patch.asr ? { ...this.current.asr, ...patch.asr } : this.current.asr,
      agent: patch.agent
        ? {
            ...this.current.agent,
            ...patch.agent,
            tools: patch.agent.tools
              ? { ...this.current.agent.tools, ...patch.agent.tools }
              : this.current.agent.tools,
            proactiveCare: patch.agent.proactiveCare
              ? { ...this.current.agent.proactiveCare, ...patch.agent.proactiveCare }
              : this.current.agent.proactiveCare,
            appWhitelist: Array.isArray(patch.agent.appWhitelist)
              ? patch.agent.appWhitelist
              : this.current.agent.appWhitelist,
            allowedSearchDirs: Array.isArray(patch.agent.allowedSearchDirs)
              ? patch.agent.allowedSearchDirs
              : this.current.agent.allowedSearchDirs,
            skillsDirs: Array.isArray(patch.agent.skillsDirs)
              ? patch.agent.skillsDirs
              : this.current.agent.skillsDirs,
            disabledSkillIds: Array.isArray(patch.agent.disabledSkillIds)
              ? patch.agent.disabledSkillIds
              : this.current.agent.disabledSkillIds,
            shortcuts: patch.agent.shortcuts
              ? { ...this.current.agent.shortcuts, ...patch.agent.shortcuts }
              : this.current.agent.shortcuts
          }
        : this.current.agent,
      localModels: Array.isArray(patch.localModels)
        ? patch.localModels
        : this.current.localModels
    };
    await this.save(this.current);
    return this.current;
  }

  private async save(config: AppConfig): Promise<void> {
    await fs.mkdir(path.dirname(this.filePath), { recursive: true });
    await fs.writeFile(this.filePath, JSON.stringify(config, null, 2), 'utf-8');
  }
}
