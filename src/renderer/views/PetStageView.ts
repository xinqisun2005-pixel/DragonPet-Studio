import {
  AIModelProfile,
  AppConfig,
  AttachedContextFile,
  BehaviorMode,
  ChatMessage,
  DisplayWorkArea,
  LoadedMod,
  LocalModelEntry,
  PendingPermissionRequest,
  ScreenCaptureResult,
  SkillEntry,
  SystemSnapshot
} from '../../shared/types';
import { ChromaSpriteRenderer } from '../engine/ChromaSpriteRenderer';
import { PetStateMachine } from '../engine/PetStateMachine';
import { VoiceRecorder } from '../engine/VoiceRecorder';
import { IconName, statusDot, svgIcon } from '../utils/icons';
import { installKineticButtonDelegation } from '../utils/kineticEffects';
import { filterSlashOptions, getAllSlashOptions } from '../utils/slashCommands';

export class PetStageView {
  private readonly root: HTMLElement;
  private config: AppConfig;
  private mods: LoadedMod[];
  private activeMod: LoadedMod | null = null;
  private display: DisplayWorkArea;

  private stageEl!: HTMLElement;
  private bubbleEl!: HTMLElement;
  private telemetryEl!: HTMLElement;
  private hudEl!: HTMLElement;
  private chatBarEl!: HTMLElement;
  private chatInputEl!: HTMLInputElement;
  private modelSwitchBtnEl!: HTMLButtonElement;
  private modelPopoverEl!: HTMLElement;
  private contextBtnEl!: HTMLButtonElement;
  private contextPopoverEl!: HTMLElement;
  private slashPopoverEl!: HTMLElement;
  private petPermCardEl!: HTMLElement;
  private contextChipsEl!: HTMLElement;
  private visionPreviewEl!: HTMLElement;
  private visionImgEl!: HTMLImageElement;
  private visionPromptEl!: HTMLInputElement;
  private visionMetaEl!: HTMLElement;
  private micBtnEl!: HTMLButtonElement;
  private behaviorPopoverEl!: HTMLElement;
  private modeBtnEl!: HTMLButtonElement;
  private canvasEl!: HTMLCanvasElement;

  private renderer!: ChromaSpriteRenderer;
  private fsm!: PetStateMachine;
  private recorder = new VoiceRecorder();
  private history: ChatMessage[] = [];

  private bubbleTimer: number | null = null;
  private hudHideTimer: number | null = null;
  private telemetryTimer: number | null = null;
  private lastIgnoreMouse = false;
  private chatOpen = false;
  private popoverOpen = false;
  private modelPopoverOpen = false;
  private contextPopoverOpen = false;
  private slashPopoverOpen = false;
  private visionPreviewOpen = false;
  private bubbleHovered = false;
  private skills: SkillEntry[] = [];
  private pendingPerm: PendingPermissionRequest | null = null;
  private streamBuffer = '';
  private pendingCapture: ScreenCaptureResult | null = null;
  private attachedFiles: AttachedContextFile[] = [];
  private attachedClipboardText: string | null = null;
  private latestReport: { path: string; name: string } | null = null;
  private selectedCategory = '全部';
  private behaviorQuery = '';
  private isSending = false;

  // Dragging state in global screen coordinates
  private pointerDown = false;
  private isDragging = false;
  private dragStartScreenX = 0;
  private dragStartScreenY = 0;
  private dragStartWinX = 0;
  private dragStartWinY = 0;
  private lastScreenX = 0;

  private rafId = 0;
  private lastTickTime = performance.now();

  constructor(
    root: HTMLElement,
    initData: {
      config: AppConfig;
      mods: LoadedMod[];
      display: DisplayWorkArea;
    }
  ) {
    this.root = root;
    this.config = initData.config;
    this.mods = initData.mods;
    this.display = initData.display;
  }

  async mount(): Promise<void> {
    installKineticButtonDelegation(this.root);
    this.root.innerHTML = `
      <div class="pet-stage" id="pet-stage">
        <div class="bubble-area">
          <div class="speech-bubble hidden" id="speech-bubble"></div>
        </div>
        <div class="behavior-popover hidden" id="behavior-popover"></div>
        <div class="model-popover hidden" id="model-popover"></div>
        <div class="context-popover hidden" id="context-popover"></div>
        <div class="slash-popover hidden" id="slash-popover"></div>
        <div class="pet-perm-card hidden" id="pet-perm-card"></div>
        <div class="vision-preview-card hidden" id="vision-preview-card">
          <div class="model-popover-header">
            <span id="vision-meta">屏幕截图预览</span>
            <div style="display:flex;gap:4px;align-items:center;">
              <button type="button" class="hud-btn" id="vision-resnip-btn" style="padding:2px 8px;font-size:11px;">${svgIcon('crop', 12)}<span>框选</span></button>
              <button type="button" class="model-close-btn" id="vision-close-btn" title="取消">${svgIcon('x', 12)}</button>
            </div>
          </div>
          <div class="vision-thumb-wrap">
            <img id="vision-preview-img" alt="屏幕截图预览" />
          </div>
          <input
            class="behavior-search"
            id="vision-prompt-input"
            type="text"
            placeholder="补充提问（回车按默认诊断发送）"
          />
          <div class="vision-preview-actions">
            <button type="button" class="hud-btn" id="vision-cancel-btn">取消</button>
            <button type="button" class="send-btn" id="vision-send-btn">发送诊断</button>
          </div>
        </div>
        <div class="chat-bar hidden" id="chat-bar">
          <div class="chat-model-row">
            <div class="chat-model-left">
              <button class="context-plus-btn" id="context-menu-btn" type="button" title="添加上下文与工作区">
                ${svgIcon('plus', 13)}
              </button>
              <button class="model-pill-btn" id="model-switch-btn" type="button" title="切换模型">
                加载中
              </button>
            </div>
            <span class="chat-model-hint" id="chat-model-hint">已就绪</span>
          </div>
          <div class="chat-context-chips hidden" id="chat-context-chips"></div>
          <div class="chat-input-row">
            <input
              class="chat-input"
              id="chat-input"
              type="text"
              placeholder="输入问题，或键入 / 调用技能"
            />
            <button class="mic-btn" id="mic-btn" title="开始或结束离线语音识别">${svgIcon('mic', 14)}</button>
            <button class="send-btn" id="send-btn">发送</button>
          </div>
        </div>
        <div class="pet-telemetry-bar hidden" id="pet-telemetry-bar">
          <span class="telemetry-metric tabular-nums" id="tm-cpu">${statusDot('accent')}<span>CPU --%</span></span>
          <span class="telemetry-sep">·</span>
          <span class="telemetry-metric tabular-nums" id="tm-mem"><span>MEM --%</span></span>
          <span class="telemetry-sep">·</span>
          <span class="telemetry-metric tabular-nums" id="tm-time">--:--</span>
          <button class="telemetry-hide-btn" id="tm-hide" title="隐藏状态监测条">${svgIcon('x', 10)}</button>
        </div>
        <div class="pet-hud" id="pet-hud">
          <button class="hud-btn" id="hud-chat" title="展开或收起对话">${svgIcon('message', 13)}<span>对话</span></button>
          <button class="hud-btn" id="hud-vision" title="截屏诊断">${svgIcon('camera', 13)}<span>识错</span></button>
          <button class="hud-btn" id="hud-clip" title="解读剪贴板">${svgIcon('clipboard', 13)}<span>剪贴板</span></button>
          <button class="hud-btn" id="hud-actions" title="预设动作">${svgIcon('play', 12)}<span>动作</span></button>
          <button class="hud-btn" id="hud-mode" title="切换行为模式">自由</button>
          <button class="hud-btn" id="hud-settings" title="打开工作台">${svgIcon('layout', 13)}<span>工作台</span></button>
        </div>
        <div class="pet-canvas-wrap">
          <canvas id="pet-canvas"></canvas>
        </div>
      </div>
    `;

    this.stageEl = document.getElementById('pet-stage')!;
    this.bubbleEl = document.getElementById('speech-bubble')!;
    this.telemetryEl = document.getElementById('pet-telemetry-bar')!;
    this.hudEl = document.getElementById('pet-hud')!;
    this.chatBarEl = document.getElementById('chat-bar')!;
    this.chatInputEl = document.getElementById('chat-input') as HTMLInputElement;
    this.modelSwitchBtnEl = document.getElementById('model-switch-btn') as HTMLButtonElement;
    this.modelPopoverEl = document.getElementById('model-popover')!;
    this.contextBtnEl = document.getElementById('context-menu-btn') as HTMLButtonElement;
    this.contextPopoverEl = document.getElementById('context-popover')!;
    this.slashPopoverEl = document.getElementById('slash-popover')!;
    this.petPermCardEl = document.getElementById('pet-perm-card')!;
    this.contextChipsEl = document.getElementById('chat-context-chips')!;
    this.visionPreviewEl = document.getElementById('vision-preview-card')!;
    this.visionImgEl = document.getElementById('vision-preview-img') as HTMLImageElement;
    this.visionPromptEl = document.getElementById('vision-prompt-input') as HTMLInputElement;
    this.visionMetaEl = document.getElementById('vision-meta')!;
    this.micBtnEl = document.getElementById('mic-btn') as HTMLButtonElement;
    this.behaviorPopoverEl = document.getElementById('behavior-popover')!;
    this.modeBtnEl = document.getElementById('hud-mode') as HTMLButtonElement;
    this.canvasEl = document.getElementById('pet-canvas') as HTMLCanvasElement;

    this.renderer = new ChromaSpriteRenderer(this.canvasEl);
    this.fsm = new PetStateMachine(this.renderer, {
      onSpeak: (text, durationMs) => this.showBubble(text, durationMs),
      onMoveWindow: (x, y) => window.petAPI.setWindowPosition(x, y),
      onSaveWindow: (x, y) => window.petAPI.saveWindowPosition(x, y)
    });

    try {
      this.skills = await window.petAPI.listSkills();
    } catch {
      this.skills = [];
    }
    await this.applyState(this.config, this.mods, true);
    this.bindEvents();
    this.startLoop();
  }

  private async applyState(
    nextConfig: AppConfig,
    nextMods: LoadedMod[],
    isFirstLoad = false
  ): Promise<void> {
    const prevModId = this.activeMod?.manifest.id;
    this.config = nextConfig;
    this.mods = nextMods;

    const targetMod =
      this.mods.find((m) => m.manifest.id === this.config.activeModId) ?? this.mods[0] ?? null;

    if (targetMod && (isFirstLoad || targetMod.manifest.id !== prevModId)) {
      this.activeMod = targetMod;
      this.stageEl.style.setProperty('--pet-h', `${targetMod.manifest.height || 230}px`);
      await this.renderer.loadMod(targetMod);
      this.fsm.setMod(targetMod);
      this.selectedCategory = '全部';
      this.behaviorQuery = '';
      this.renderBehaviorPopover();
      if (isFirstLoad && targetMod.persona.greeting) {
        this.showBubble(targetMod.persona.greeting, 4800);
      }
    }

    const bounds = await window.petAPI.getWindowBounds();
    this.display = await window.petAPI.getDisplayWorkArea();
    this.fsm.setWindowMetrics(
      bounds.x,
      bounds.y,
      bounds.width,
      bounds.height,
      this.display.workArea
    );
    this.fsm.setBehaviorMode(this.config.behaviorMode);
    this.fsm.setAutoChatter(
      this.config.autoChatterEnabled,
      this.config.autoChatterIntervalSec
    );
    this.applyScale();
    this.updateModeButton();
    this.syncTelemetryOverlay();
    this.renderModelSwitcher();
    this.renderContextChips();
    const voiceKey = this.config.agent?.shortcuts?.toggleVoice;
    this.micBtnEl.title = voiceKey
      ? `点击或按 ${voiceKey} 开始/结束语音识别`
      : '点击开始/结束语音识别';
  }

  private getActiveModelLabel(): { icon: IconName; name: string; sub: string } {
    const ai = this.config.ai;
    const isLocal = /127\.0\.0\.1|localhost|::1|0\.0\.0\.0/i.test(ai.baseUrl);
    const activeProfile = (this.config.aiProfiles ?? []).find(
      (p) =>
        p.id === this.config.activeAiProfileId ||
        (p.baseUrl === ai.baseUrl && p.model === ai.model)
    );
    if (activeProfile) {
      return { icon: 'cloud', name: activeProfile.name, sub: activeProfile.model };
    }
    const activeLocal = (this.config.localModels ?? []).find(
      (m) =>
        m.id === this.config.activeLocalModelId ||
        (m.baseUrl === ai.baseUrl && m.model === ai.model)
    );
    if (activeLocal) {
      return { icon: 'monitor', name: activeLocal.name, sub: activeLocal.runtime };
    }
    const rawName = (ai.model || '未配置模型').split('/').pop() || ai.model || '未配置模型';
    return {
      icon: isLocal ? 'monitor' : 'cloud',
      name: rawName,
      sub: isLocal ? '本地接口' : '云端接口'
    };
  }

  private renderModelSwitcher(): void {
    const active = this.getActiveModelLabel();
    const shortName = active.name.length > 20 ? `${active.name.slice(0, 19)}…` : active.name;
    this.modelSwitchBtnEl.innerHTML = `${svgIcon(active.icon, 12)}<span>${this.escapeHtml(shortName)}</span>${svgIcon('chevronDown', 11)}`;

    const hintEl = document.getElementById('chat-model-hint');
    if (hintEl) {
      hintEl.textContent = this.config.agent?.enabled
        ? this.config.agent.engine === 'legacy'
          ? '内置引擎'
          : 'OpenCode'
        : '纯对话';
    }

    const profiles = this.config.aiProfiles ?? [];
    const locals = this.config.localModels ?? [];
    this.modelPopoverEl.innerHTML = '';

    const header = document.createElement('div');
    header.className = 'model-popover-header';
    header.innerHTML = `
      <span>切换模型</span>
      <button type="button" class="model-close-btn" title="关闭">${svgIcon('x', 12)}</button>
    `;
    header.querySelector('.model-close-btn')?.addEventListener('click', (ev) => {
      ev.stopPropagation();
      this.toggleModelPopover(false);
    });
    this.modelPopoverEl.appendChild(header);

    const scrollBody = document.createElement('div');
    scrollBody.className = 'model-popover-body';
    this.modelPopoverEl.appendChild(scrollBody);

    const addGroup = (title: string) => {
      const h = document.createElement('div');
      h.className = 'model-group-title';
      h.textContent = title;
      scrollBody.appendChild(h);
    };

    addGroup('云端预设');
    if (profiles.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'model-empty';
      empty.textContent = '暂无已存云端预设（可在设置页保存多个 API 模型）';
      scrollBody.appendChild(empty);
    } else {
      for (const p of profiles) {
        const isCurrent =
          this.config.activeAiProfileId === p.id ||
          (this.config.ai.baseUrl === p.baseUrl && this.config.ai.model === p.model);
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `model-option-btn ${isCurrent ? 'active' : ''}`;
        btn.innerHTML = `
          <span class="model-opt-main">
            <strong>${this.escapeHtml(p.name)}</strong>
            <small>${this.escapeHtml(p.model)}</small>
          </span>
          <span class="model-opt-tag">${isCurrent ? '✓ 当前' : '切换'}</span>
        `;
        btn.addEventListener('click', () => {
          void this.switchToCloudProfile(p);
        });
        scrollBody.appendChild(btn);
      }
    }

    addGroup('本地模型 (GGUF / Ollama)');
    if (locals.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'model-empty';
      empty.textContent = '暂无本地模型（可在设置页扫描或探测）';
      scrollBody.appendChild(empty);
    } else {
      for (const m of locals) {
        const isCurrent =
          this.config.activeLocalModelId === m.id ||
          (this.config.ai.baseUrl === m.baseUrl && this.config.ai.model === m.model);
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `model-option-btn ${isCurrent ? 'active' : ''}`;
        btn.innerHTML = `
          <span class="model-opt-main">
            <strong>${this.escapeHtml(m.name)}</strong>
            <small>${this.escapeHtml(m.runtime)} · ${this.escapeHtml(m.baseUrl)}</small>
          </span>
          <span class="model-opt-tag">${isCurrent ? '✓ 当前' : '切换'}</span>
        `;
        btn.addEventListener('click', () => {
          void this.switchToLocalEntry(m);
        });
        scrollBody.appendChild(btn);
      }
    }

    const manageBtn = document.createElement('button');
    manageBtn.type = 'button';
    manageBtn.className = 'model-manage-btn';
    manageBtn.textContent = '管理更多模型预设';
    manageBtn.addEventListener('click', () => {
      this.toggleModelPopover(false);
      void window.petAPI.openSettings();
    });
    this.modelPopoverEl.appendChild(manageBtn);
  }

  private async switchToCloudProfile(profile: AIModelProfile): Promise<void> {
    this.toggleModelPopover(false);
    this.config = await window.petAPI.updateConfig({
      activeAiProfileId: profile.id,
      activeLocalModelId: '',
      ai: {
        ...this.config.ai,
        baseUrl: profile.baseUrl,
        apiKey: profile.apiKey,
        model: profile.model,
        temperature: profile.temperature ?? this.config.ai.temperature,
        maxTokens: profile.maxTokens ?? this.config.ai.maxTokens,
        weakModelGuardrails:
          profile.weakModelGuardrails ?? this.config.ai.weakModelGuardrails
      }
    });
    this.renderModelSwitcher();
    this.showBubble(`已切换至云端模型：${profile.name} (${profile.model})`, 3600);
  }

  private async switchToLocalEntry(entry: LocalModelEntry): Promise<void> {
    this.toggleModelPopover(false);
    this.config = await window.petAPI.updateConfig({
      activeAiProfileId: '',
      activeLocalModelId: entry.id,
      ai: {
        ...this.config.ai,
        baseUrl: entry.baseUrl,
        apiKey: entry.apiKey ?? '',
        model: entry.model
      }
    });
    this.renderModelSwitcher();

    // Check if local server is online; if not and launcher is configured, auto-start it cleanly!
    const probe = await window.petAPI.testAiConnection(entry.baseUrl, entry.apiKey);
    if (probe.ok) {
      if (probe.models[0] && probe.models[0] !== entry.model) {
        this.config = await window.petAPI.updateConfig({
          ai: { ...this.config.ai, model: probe.models[0] }
        });
      }
      this.showBubble(`已切换至本地模型：${entry.name}（服务已在线）`, 3600);
      return;
    }

    if (entry.executablePath) {
      this.showBubble(`正在自动拉起本地模型 ${entry.name}，请稍候 10~25 秒...`, 22000);
      try {
        await window.petAPI.startLocalModel(entry);
        const ready = await window.petAPI.testAiConnection(entry.baseUrl, entry.apiKey);
        if (ready.ok && ready.models[0]) {
          this.config = await window.petAPI.updateConfig({
            ai: { ...this.config.ai, model: ready.models[0] }
          });
        }
        this.showBubble(`本地模型 ${entry.name} 已就绪，随时可以对话啦！`, 4500);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        this.showBubble(`本地模型启动失败：${msg}`, 6000);
      }
    } else {
      this.showBubble(`已切换为 ${entry.name}，请确认本地服务 ${entry.baseUrl} 已启动。`, 4500);
    }
  }

  private toggleModelPopover(open: boolean): void {
    this.modelPopoverOpen = open;
    this.modelPopoverEl.classList.toggle('hidden', !open);
    if (open) {
      this.togglePopover(false);
      this.toggleContextPopover(false);
      this.toggleSlashPopover(false);
      this.renderModelSwitcher();
      this.stageEl.classList.add('controls-visible');
      this.updateIgnoreMouse(false);
    }
  }

  private toggleContextPopover(open: boolean): void {
    this.contextPopoverOpen = open;
    this.contextPopoverEl.classList.toggle('hidden', !open);
    if (open) {
      this.togglePopover(false);
      this.toggleModelPopover(false);
      this.toggleSlashPopover(false);
      this.renderContextPopover();
      this.stageEl.classList.add('controls-visible');
      this.updateIgnoreMouse(false);
    }
  }

  private toggleSlashPopover(open: boolean, query = '/'): void {
    this.slashPopoverOpen = open;
    this.slashPopoverEl.classList.toggle('hidden', !open);
    if (open) {
      this.togglePopover(false);
      this.toggleModelPopover(false);
      this.toggleContextPopover(false);
      this.renderSlashPopover(query);
      this.stageEl.classList.add('controls-visible');
      this.updateIgnoreMouse(false);
    }
  }

  private renderSlashPopover(rawInput: string): void {
    const opts = rawInput.trimStart().startsWith('/')
      ? filterSlashOptions(rawInput, this.skills)
      : getAllSlashOptions(this.skills);

    this.slashPopoverEl.innerHTML = '';

    const header = document.createElement('div');
    header.className = 'model-popover-header';
    header.innerHTML = `
      <span>技能与指令 (${opts.length})</span>
      <button type="button" class="model-close-btn" title="关闭">${svgIcon('x', 12)}</button>
    `;
    header.querySelector('.model-close-btn')?.addEventListener('click', (ev) => {
      ev.stopPropagation();
      this.toggleSlashPopover(false);
    });
    this.slashPopoverEl.appendChild(header);

    const body = document.createElement('div');
    body.className = 'model-popover-body';
    this.slashPopoverEl.appendChild(body);

    if (opts.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'model-empty';
      empty.textContent = '没有匹配的技能或指令，可在工作台添加任意外部 Skills 目录';
      body.appendChild(empty);
      return;
    }

    for (const opt of opts.slice(0, 18)) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'model-option-btn';
      btn.innerHTML = `
        <span class="model-opt-main">
          <strong>${this.escapeHtml(opt.label)}</strong>
          <small>${this.escapeHtml(opt.description)}</small>
        </span>
        <span class="model-opt-tag">${this.escapeHtml(opt.badge)}</span>
      `;
      btn.addEventListener('click', () => {
        this.toggleSlashPopover(false);
        const instantCmds = new Set(['clear', 'new', 'compact', 'workspace', 'screen', 'snip', 'skills', 'help']);
        if (opt.kind === 'builtin' && instantCmds.has(opt.command)) {
          void this.sendChatMessage(`/${opt.command}`);
        } else {
          this.chatInputEl.value = `/${opt.command} `;
          this.chatInputEl.focus();
        }
      });
      body.appendChild(btn);
    }
  }

  private renderContextPopover(): void {
    const ws = this.config.agent?.activeWorkspaceDir || '';
    const wsName = ws ? ws.split(/[\\/]/).pop() || ws : '未设置（点击选择）';

    this.contextPopoverEl.innerHTML = '';

    const header = document.createElement('div');
    header.className = 'model-popover-header';
    header.innerHTML = `
      <span>上下文与工作区</span>
      <button type="button" class="model-close-btn" title="关闭">${svgIcon('x', 12)}</button>
    `;
    header.querySelector('.model-close-btn')?.addEventListener('click', (ev) => {
      ev.stopPropagation();
      this.toggleContextPopover(false);
    });
    this.contextPopoverEl.appendChild(header);

    const body = document.createElement('div');
    body.className = 'model-popover-body';
    this.contextPopoverEl.appendChild(body);

    const addGroup = (title: string) => {
      const h = document.createElement('div');
      h.className = 'model-group-title';
      h.textContent = title;
      body.appendChild(h);
    };

    const addItem = (
      icon: IconName,
      title: string,
      desc: string,
      rightTag: string,
      onClick: () => void | Promise<void>
    ) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'model-option-btn';
      btn.innerHTML = `
        <span class="model-opt-main">
          <strong class="opt-title-ic">${svgIcon(icon, 13)}<span>${this.escapeHtml(title)}</span></strong>
          <small>${this.escapeHtml(desc)}</small>
        </span>
        <span class="model-opt-tag tabular-nums">${this.escapeHtml(rightTag)}</span>
      `;
      btn.addEventListener('click', () => {
        this.toggleContextPopover(false);
        void onClick();
      });
      body.appendChild(btn);
    };

    addGroup('上下文');
    addItem('paperclip', '添加文件', '附加代码、Markdown 或截图', '选择', async () => {
      const picked = await window.petAPI.pickContextFiles();
      if (picked.length === 0) return;
      for (const item of picked) {
        if (!this.attachedFiles.some((f) => f.path === item.path)) {
          this.attachedFiles.push(item);
        }
      }
      this.attachedFiles = this.attachedFiles.slice(0, 4);
      this.renderContextChips();
      this.chatInputEl.focus();
    });

    addItem(
      'folder',
      '设置工作区目录',
      `当前：${wsName}`,
      ws ? '更换' : '选择',
      async () => {
        const chosen = await window.petAPI.pickWorkspaceDir();
        if (!chosen) return;
        const folder = chosen.split(/[\\/]/).pop() || chosen;
        this.showBubble(`已绑定工作区「${folder}」。`, 4200);
        this.renderContextChips();
      }
    );

    addItem('clipboard', '附加剪贴板', '将复制的报错或文本加入本次提问', '读取', async () => {
      const clip = await window.petAPI.readClipboardPreview();
      if (!clip) {
        this.showBubble('当前剪贴板为空。', 3200);
        return;
      }
      this.attachedClipboardText = clip;
      this.renderContextChips();
      this.chatInputEl.focus();
    });

    addGroup('快捷能力');
    addItem(
      'blocks',
      '调用技能与指令',
      `已启用 ${this.skills.filter((s) => s.enabled).length} 个外部技能`,
      '/',
      () => {
        this.chatInputEl.value = '/';
        this.chatInputEl.focus();
        this.toggleSlashPopover(true, '/');
      }
    );
    addItem('camera', '全屏截屏识错', '采集屏幕并预览确认', 'Alt+Shift+P', async () => {
      const shot = await window.petAPI.captureFullScreen();
      this.openVisionPreview(shot);
    });

    addItem('crop', '框选区域截图', '拖拽框选局部报错区域', 'Alt+Shift+X', async () => {
      const shot = await window.petAPI.startRegionSnip();
      if (shot) this.openVisionPreview(shot);
    });

    addItem('globe', '隔离浏览器排错', '使用独立 Edge 或 Chrome 检查页面报错', '填入', () => {
      this.chatInputEl.value = '帮我在隔离浏览器里打开并检查页面控制台报错：http://localhost:';
      this.chatInputEl.focus();
    });

    addItem('code', '在 VS Code 打开', ws ? `打开 ${wsName}` : '打开草稿目录', '打开', async () => {
      if (ws) {
        await window.petAPI.openFileInVsCode(ws);
      } else {
        await window.petAPI.openDraftsFolder();
      }
    });

    addGroup('工作台');
    addItem('settings', '打开 DragonPet 工作台', '管理模型、工作区、安全策略与日志', '打开', async () => {
      await window.petAPI.openSettings();
    });
  }

  private renderContextChips(): void {
    const ws = this.config.agent?.activeWorkspaceDir || '';
    this.contextChipsEl.innerHTML = '';

    const hasAnything =
      Boolean(ws) ||
      this.attachedFiles.length > 0 ||
      Boolean(this.attachedClipboardText) ||
      Boolean(this.latestReport);
    this.contextChipsEl.classList.toggle('hidden', !hasAnything);
    if (!hasAnything) return;

    if (ws) {
      const folder = ws.split(/[\\/]/).pop() || ws;
      const chip = document.createElement('span');
      chip.className = 'ctx-chip ws';
      chip.title = `当前工作区：${ws}`;
      chip.innerHTML = `<button type="button" class="ctx-chip-label">${svgIcon('folder', 11)}<span>${this.escapeHtml(folder)}</span></button><button type="button" class="ctx-chip-x" title="取消绑定">${svgIcon('x', 10)}</button>`;
      chip.querySelector('.ctx-chip-label')?.addEventListener('click', async () => {
        await window.petAPI.pickWorkspaceDir();
      });
      chip.querySelector('.ctx-chip-x')?.addEventListener('click', async (ev) => {
        ev.stopPropagation();
        await window.petAPI.updateConfig({
          agent: { ...this.config.agent, activeWorkspaceDir: '' }
        });
      });
      this.contextChipsEl.appendChild(chip);
    }

    for (const file of this.attachedFiles) {
      const chip = document.createElement('span');
      chip.className = 'ctx-chip file';
      chip.title = file.path;
      chip.innerHTML = `<span class="ctx-chip-text">${svgIcon('paperclip', 11)}<span>${this.escapeHtml(file.name)}</span></span><button type="button" class="ctx-chip-x" title="移除">${svgIcon('x', 10)}</button>`;
      chip.querySelector('.ctx-chip-x')?.addEventListener('click', () => {
        this.attachedFiles = this.attachedFiles.filter((f) => f.id !== file.id);
        this.renderContextChips();
      });
      this.contextChipsEl.appendChild(chip);
    }

    if (this.attachedClipboardText) {
      const chip = document.createElement('span');
      chip.className = 'ctx-chip file';
      chip.title = this.attachedClipboardText.slice(0, 140);
      chip.innerHTML = `<span class="ctx-chip-text tabular-nums">${svgIcon('clipboard', 11)}<span>剪贴板 · ${this.attachedClipboardText.length} 字</span></span><button type="button" class="ctx-chip-x" title="移除">${svgIcon('x', 10)}</button>`;
      chip.querySelector('.ctx-chip-x')?.addEventListener('click', () => {
        this.attachedClipboardText = null;
        this.renderContextChips();
      });
      this.contextChipsEl.appendChild(chip);
    }

    if (this.latestReport) {
      const rep = this.latestReport;
      const chip = document.createElement('span');
      chip.className = 'ctx-chip report';
      chip.title = `在 VS Code 打开：${rep.path}`;
      chip.innerHTML = `<button type="button" class="ctx-chip-label">${svgIcon('fileText', 11)}<span>${this.escapeHtml(rep.name)}</span></button><button type="button" class="ctx-chip-x" title="关闭">${svgIcon('x', 10)}</button>`;
      chip.querySelector('.ctx-chip-label')?.addEventListener('click', async () => {
        await window.petAPI.openFileInVsCode(rep.path);
      });
      chip.querySelector('.ctx-chip-x')?.addEventListener('click', (ev) => {
        ev.stopPropagation();
        this.latestReport = null;
        this.renderContextChips();
      });
      this.contextChipsEl.appendChild(chip);
    }
  }

  private escapeHtml(str: string): string {
    return str
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;');
  }

  private syncTelemetryOverlay(): void {
    const visible = this.config.agent?.showSystemOverlay !== false;
    this.telemetryEl.classList.toggle('hidden', !visible);

    if (visible) {
      if (!this.telemetryTimer) {
        void this.refreshTelemetryBar();
        this.telemetryTimer = window.setInterval(() => {
          void this.refreshTelemetryBar();
        }, 2000);
      }
    } else if (this.telemetryTimer) {
      window.clearInterval(this.telemetryTimer);
      this.telemetryTimer = null;
    }
  }

  private async refreshTelemetryBar(): Promise<void> {
    if (this.config.agent?.showSystemOverlay === false) return;
    try {
      const snap: SystemSnapshot = await window.petAPI.getSystemSnapshot();
      const cpuEl = document.getElementById('tm-cpu');
      const memEl = document.getElementById('tm-mem');
      const timeEl = document.getElementById('tm-time');
      const cpuWarn = this.config.agent?.proactiveCare?.cpuThresholdPercent ?? 88;
      const memWarn = this.config.agent?.proactiveCare?.memoryThresholdPercent ?? 88;

      if (cpuEl) {
        const cpuTone = snap.cpuPercent >= cpuWarn ? 'err' : snap.cpuPercent >= 70 ? 'warn' : 'ok';
        cpuEl.innerHTML = `${statusDot(cpuTone)}<span>CPU ${snap.cpuPercent.toFixed(1)}%</span>`;
        cpuEl.className = `telemetry-metric tabular-nums ${
          snap.cpuPercent >= cpuWarn ? 'danger' : snap.cpuPercent >= 70 ? 'warn' : ''
        }`;
      }
      if (memEl) {
        memEl.textContent = `MEM ${snap.memoryUsedPercent.toFixed(1)}%`;
        memEl.className = `telemetry-metric tabular-nums ${
          snap.memoryUsedPercent >= memWarn ? 'danger' : snap.memoryUsedPercent >= 75 ? 'warn' : ''
        }`;
      }
      if (timeEl) {
        timeEl.textContent = snap.localTime.slice(11, 16);
      }
      this.telemetryEl.title = `CPU: ${snap.cpuPercent}% (${snap.cpuCores}核) | 内存: ${snap.memoryUsedGb}/${snap.memoryTotalGb} GB | 开机: ${snap.uptimeHours}h | 时间: ${snap.localTime.slice(11, 19)}`;
    } catch {
      // Ignore transient telemetry fetch errors
    }
  }

  private applyScale(): void {
    const s = Math.max(0.6, Math.min(1.6, this.config.scale || 1));
    this.canvasEl.style.transform = `scale(${s})`;
    this.canvasEl.style.transformOrigin = 'bottom center';
  }

  private updateModeButton(): void {
    const labelMap: Record<BehaviorMode, string> = {
      auto: '自由',
      stay: '待机',
      sleep: '打盹'
    };
    this.modeBtnEl.textContent = labelMap[this.config.behaviorMode];
  }

  private renderBehaviorPopover(): void {
    const behaviors = this.activeMod?.behaviors ?? [];
    this.behaviorPopoverEl.innerHTML = '';

    if (behaviors.length === 0) {
      this.behaviorPopoverEl.innerHTML =
        '<span style="font-size:12px;color:#ccc">当前 Mod 暂无预设动作</span>';
      return;
    }

    // Simple layout for small mods, categorized + searchable layout for large packs (e.g. 92 actions)
    if (behaviors.length <= 10) {
      const grid = document.createElement('div');
      grid.className = 'behavior-grid';
      for (const b of behaviors) {
        const btn = document.createElement('button');
        btn.className = 'hud-btn';
        btn.textContent = b.label;
        btn.addEventListener('click', () => {
          this.fsm.triggerPreset(b, true);
          this.togglePopover(false);
        });
        grid.appendChild(btn);
      }
      this.behaviorPopoverEl.appendChild(grid);
      return;
    }

    const categories = ['全部', ...Array.from(new Set(behaviors.map((b) => b.category || '其他')))];
    if (!categories.includes(this.selectedCategory)) {
      this.selectedCategory = '全部';
    }

    const toolbar = document.createElement('div');
    toolbar.className = 'behavior-toolbar';

    const searchInput = document.createElement('input');
    searchInput.className = 'behavior-search';
    searchInput.type = 'text';
    searchInput.placeholder = `搜索 ${behaviors.length} 个动作...`;
    searchInput.value = this.behaviorQuery;
    searchInput.addEventListener('input', () => {
      this.behaviorQuery = searchInput.value;
      renderGrid();
    });

    const randomBtn = document.createElement('button');
    randomBtn.className = 'hud-btn';
    randomBtn.innerHTML = `${svgIcon('shuffle', 12)}<span>随机</span>`;
    randomBtn.addEventListener('click', () => {
      const pick = behaviors[Math.floor(Math.random() * behaviors.length)];
      if (pick) {
        this.fsm.triggerPreset(pick, true);
        this.togglePopover(false);
      }
    });

    toolbar.appendChild(searchInput);
    toolbar.appendChild(randomBtn);
    this.behaviorPopoverEl.appendChild(toolbar);

    const catBar = document.createElement('div');
    catBar.className = 'behavior-cats';
    for (const cat of categories) {
      const cbtn = document.createElement('button');
      cbtn.className = `behavior-cat-btn ${cat === this.selectedCategory ? 'active' : ''}`;
      cbtn.textContent = cat;
      cbtn.addEventListener('click', () => {
        this.selectedCategory = cat;
        this.renderBehaviorPopover();
      });
      catBar.appendChild(cbtn);
    }
    this.behaviorPopoverEl.appendChild(catBar);

    const grid = document.createElement('div');
    grid.className = 'behavior-grid';
    this.behaviorPopoverEl.appendChild(grid);

    const renderGrid = () => {
      grid.innerHTML = '';
      const q = this.behaviorQuery.trim().toLowerCase();
      const filtered = behaviors.filter((b) => {
        const catOk =
          this.selectedCategory === '全部' ||
          (b.category || '其他') === this.selectedCategory;
        const qOk = !q || b.label.toLowerCase().includes(q) || b.id.toLowerCase().includes(q);
        return catOk && qOk;
      });

      if (filtered.length === 0) {
        grid.innerHTML = '<span style="font-size:12px;color:#b8b0d0">没有匹配的动作</span>';
        return;
      }

      for (const b of filtered) {
        const btn = document.createElement('button');
        btn.className = 'hud-btn';
        btn.textContent = b.label;
        btn.addEventListener('click', () => {
          this.fsm.triggerPreset(b, true);
          this.togglePopover(false);
        });
        grid.appendChild(btn);
      }
    };

    renderGrid();
  }

  private bindEvents(): void {
    window.petAPI.onStateUpdated(({ config, mods }) => {
      void this.applyState(config, mods, false);
    });

    window.petAPI.onAgentDashboardUpdated((payload) => {
      if (payload.skills) {
        this.skills = payload.skills;
      }
    });

    window.petAPI.onPermissionAsked((req) => {
      this.pendingPerm = req;
      this.renderPetPermissionCard();
      this.stageEl.classList.add('controls-visible');
      this.updateIgnoreMouse(false);
    });

    window.petAPI.onPermissionReplied(({ requestID }) => {
      if (this.pendingPerm?.requestID === requestID) {
        this.pendingPerm = null;
        this.renderPetPermissionCard();
      }
    });

    window.petAPI.onChatStream((ev) => {
      if (!this.isSending) return;
      if (ev.kind === 'delta' && ev.text) {
        this.streamBuffer += ev.text;
        this.showBubble(this.streamBuffer, 25000, 'OpenCode 流式回复中');
      }
    });

    window.petAPI.onTriggerBehavior((behaviorId) => {
      const target = this.activeMod?.behaviors.find((b) => b.id === behaviorId);
      if (target) {
        this.fsm.triggerPreset(target, true);
      }
    });

    window.petAPI.onFocusChat(() => {
      this.toggleChat(true);
      this.chatInputEl.focus();
    });

    window.petAPI.onToggleVoice(() => {
      if (!this.chatOpen) {
        this.toggleChat(true);
      }
      void this.toggleVoiceRecording();
    });

    window.petAPI.onScreenCaptured((shot) => {
      this.openVisionPreview(shot);
    });

    window.petAPI.onAgentStatus((ev) => {
      if (!this.isSending) return;
      if (ev.phase === 'thinking' || ev.phase === 'tool_start' || ev.phase === 'tool_done') {
        this.showBubble(ev.label, 20000);
      }
    });

    window.petAPI.onAgentProactive((ev) => {
      this.fsm.noteInteraction();
      this.showBubble(ev.text, 9000);
      this.fsm.reactToMood(ev.mood, ev.action);
      if (ev.speakTts) {
        this.speakTts(ev.text);
      }
    });

    window.petAPI.onQuickPrompt((promptText) => {
      void this.sendChatMessage(promptText);
    });

    // Hit-test & dynamic click-through on mousemove
    window.addEventListener('mousemove', (ev) => {
      if (this.pointerDown || this.isDragging) return;
      const hit = this.hitTestInteractive(ev.clientX, ev.clientY);
      this.updateIgnoreMouse(!hit);
      if (hit) {
        this.showHudTemporarily();
      }
    });

    window.addEventListener('mouseleave', () => {
      if (!this.pointerDown && !this.chatOpen && !this.popoverOpen) {
        this.updateIgnoreMouse(true);
      }
    });

    // Drag-to-pick-up & pat interaction on pet canvas
    this.canvasEl.addEventListener('pointerdown', (ev) => {
      if (ev.button === 2) {
        void window.petAPI.showContextMenu();
        return;
      }
      if (ev.button !== 0) return;

      const rect = this.canvasEl.getBoundingClientRect();
      const scale = this.config.scale || 1;
      const cx = (ev.clientX - rect.left) / scale;
      const cy = (ev.clientY - rect.top) / scale;
      if (!this.renderer.isOpaqueAt(cx, cy)) return;

      this.pointerDown = true;
      this.isDragging = false;
      this.dragStartScreenX = ev.screenX;
      this.dragStartScreenY = ev.screenY;
      this.lastScreenX = ev.screenX;

      const curPos = this.fsm.getWindowPos();
      this.dragStartWinX = curPos.x;
      this.dragStartWinY = curPos.y;
      this.canvasEl.setPointerCapture(ev.pointerId);
      this.updateIgnoreMouse(false);

      void window.petAPI.getWindowBounds().then((bounds) => {
        if (this.pointerDown && !this.isDragging) {
          this.dragStartWinX = bounds.x;
          this.dragStartWinY = bounds.y;
        }
      });
    });

    this.canvasEl.addEventListener('pointermove', (ev) => {
      if (!this.pointerDown) return;
      const dx = ev.screenX - this.dragStartScreenX;
      const dy = ev.screenY - this.dragStartScreenY;

      if (!this.isDragging && Math.hypot(dx, dy) > 4) {
        this.isDragging = true;
        this.canvasEl.classList.add('dragging');
        this.fsm.beginDrag();
      }

      if (this.isDragging) {
        const deltaX = ev.screenX - this.lastScreenX;
        this.lastScreenX = ev.screenX;
        this.fsm.updateDrag(this.dragStartWinX + dx, this.dragStartWinY + dy, deltaX);
      }
    });

    const finishPointer = async (ev: PointerEvent) => {
      if (!this.pointerDown) return;
      this.pointerDown = false;
      if (this.canvasEl.hasPointerCapture(ev.pointerId)) {
        this.canvasEl.releasePointerCapture(ev.pointerId);
      }
      this.canvasEl.classList.remove('dragging');

      if (this.isDragging) {
        this.isDragging = false;
        this.display = await window.petAPI.getDisplayWorkArea();
        this.fsm.endDrag(this.display.workArea);
      } else {
        this.fsm.pat();
      }
    };

    this.canvasEl.addEventListener('pointerup', finishPointer);
    this.canvasEl.addEventListener('pointercancel', finishPointer);

    // HUD buttons
    document.getElementById('tm-hide')?.addEventListener('click', (ev) => {
      ev.stopPropagation();
      void window.petAPI.updateConfig({
        agent: { ...this.config.agent, showSystemOverlay: false }
      });
    });

    document.getElementById('hud-chat')?.addEventListener('click', () => {
      this.toggleChat(!this.chatOpen);
    });

    document.getElementById('hud-vision')?.addEventListener('click', async () => {
      try {
        const shot = await window.petAPI.captureFullScreen();
        this.openVisionPreview(shot);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        this.showBubble(`截屏失败：${msg}`, 5000);
      }
    });

    document.getElementById('vision-close-btn')?.addEventListener('click', () => {
      this.closeVisionPreview();
    });
    document.getElementById('vision-cancel-btn')?.addEventListener('click', () => {
      this.closeVisionPreview();
    });
    document.getElementById('vision-resnip-btn')?.addEventListener('click', async () => {
      this.closeVisionPreview();
      try {
        const shot = await window.petAPI.startRegionSnip();
        if (shot) this.openVisionPreview(shot);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        this.showBubble(`框选截图失败：${msg}`, 5000);
      }
    });
    document.getElementById('vision-send-btn')?.addEventListener('click', () => {
      void this.confirmSendVision();
    });
    this.visionPromptEl.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter' && !ev.isComposing) {
        ev.preventDefault();
        void this.confirmSendVision();
      } else if (ev.key === 'Escape') {
        this.closeVisionPreview();
      }
    });

    document.getElementById('hud-clip')?.addEventListener('click', () => {
      void this.sendChatMessage(
        '帮我看看我剪贴板里刚复制的内容：如果是代码报错请简要解释原因，如果是英文请翻译成中文，否则帮我一句话总结。'
      );
    });

    document.getElementById('hud-actions')?.addEventListener('click', () => {
      this.togglePopover(!this.popoverOpen);
    });

    this.modeBtnEl.addEventListener('click', () => {
      const order: BehaviorMode[] = ['auto', 'stay', 'sleep'];
      const next = order[(order.indexOf(this.config.behaviorMode) + 1) % order.length];
      void window.petAPI.updateConfig({ behaviorMode: next });
    });

    document.getElementById('hud-settings')?.addEventListener('click', () => {
      void window.petAPI.openSettings();
    });

    // Chat submit, Context Menu (+), Model Switcher & Voice input
    this.contextBtnEl.addEventListener('click', (ev) => {
      ev.stopPropagation();
      this.toggleContextPopover(!this.contextPopoverOpen);
    });

    this.modelSwitchBtnEl.addEventListener('click', (ev) => {
      ev.stopPropagation();
      this.toggleModelPopover(!this.modelPopoverOpen);
    });

    // Pause bubble auto-hide while hovering/scrolling so long answers never vanish mid-read
    this.bubbleEl.addEventListener('mouseenter', () => {
      this.bubbleHovered = true;
      if (this.bubbleTimer) {
        window.clearTimeout(this.bubbleTimer);
        this.bubbleTimer = null;
      }
    });
    this.bubbleEl.addEventListener('mouseleave', () => {
      this.bubbleHovered = false;
      if (!this.bubbleEl.classList.contains('hidden')) {
        if (this.bubbleTimer) window.clearTimeout(this.bubbleTimer);
        this.bubbleTimer = window.setTimeout(() => {
          if (!this.bubbleHovered) {
            this.bubbleEl.classList.add('hidden');
          }
        }, 4200);
      }
    });

    document.getElementById('send-btn')?.addEventListener('click', () => {
      void this.sendChatMessage(this.chatInputEl.value);
    });

    this.chatInputEl.addEventListener('input', () => {
      const val = this.chatInputEl.value;
      if (/^\/\S*$/.test(val.trimStart())) {
        this.toggleSlashPopover(true, val);
      } else if (this.slashPopoverOpen) {
        this.toggleSlashPopover(false);
      }
    });

    this.chatInputEl.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter' && !ev.isComposing) {
        ev.preventDefault();
        this.toggleSlashPopover(false);
        void this.sendChatMessage(this.chatInputEl.value);
      } else if (ev.key === 'Escape') {
        if (this.slashPopoverOpen) {
          this.toggleSlashPopover(false);
        } else {
          this.toggleChat(false);
        }
      }
    });

    this.micBtnEl.addEventListener('click', () => {
      void this.toggleVoiceRecording();
    });
  }

  private hitTestInteractive(clientX: number, clientY: number): boolean {
    if (
      this.chatOpen ||
      this.popoverOpen ||
      this.modelPopoverOpen ||
      this.contextPopoverOpen ||
      this.slashPopoverOpen ||
      this.visionPreviewOpen ||
      Boolean(this.pendingPerm)
    ) {
      const el = document.elementFromPoint(clientX, clientY);
      if (
        el &&
        (this.chatBarEl.contains(el) ||
          this.behaviorPopoverEl.contains(el) ||
          this.modelPopoverEl.contains(el) ||
          this.contextPopoverEl.contains(el) ||
          this.slashPopoverEl.contains(el) ||
          this.petPermCardEl.contains(el) ||
          this.visionPreviewEl.contains(el))
      ) {
        return true;
      }
    }

    const el = document.elementFromPoint(clientX, clientY);
    if (
      el &&
      (this.hudEl.contains(el) ||
        this.bubbleEl.contains(el) ||
        this.telemetryEl.contains(el))
    ) {
      return true;
    }

    const rect = this.canvasEl.getBoundingClientRect();
    if (
      clientX >= rect.left &&
      clientX <= rect.right &&
      clientY >= rect.top &&
      clientY <= rect.bottom
    ) {
      const scale = this.config.scale || 1;
      const cx = (clientX - rect.left) / scale;
      const cy = (clientY - rect.top) / scale;
      return this.renderer.isOpaqueAt(cx, cy);
    }

    return false;
  }

  private updateIgnoreMouse(ignore: boolean): void {
    if (this.config.clickThroughLocked) {
      if (!this.lastIgnoreMouse) {
        this.lastIgnoreMouse = true;
        window.petAPI.setIgnoreMouseEvents(true);
      }
      return;
    }
    const effectiveIgnore =
      ignore &&
      !this.chatOpen &&
      !this.popoverOpen &&
      !this.modelPopoverOpen &&
      !this.contextPopoverOpen &&
      !this.slashPopoverOpen &&
      !this.visionPreviewOpen &&
      !this.pendingPerm &&
      !this.pointerDown;
    if (effectiveIgnore !== this.lastIgnoreMouse) {
      this.lastIgnoreMouse = effectiveIgnore;
      window.petAPI.setIgnoreMouseEvents(effectiveIgnore);
    }
  }

  private showHudTemporarily(): void {
    this.stageEl.classList.add('controls-visible');
    if (this.hudHideTimer) window.clearTimeout(this.hudHideTimer);
    this.hudHideTimer = window.setTimeout(() => {
      if (!this.chatOpen && !this.popoverOpen) {
        this.stageEl.classList.remove('controls-visible');
      }
    }, 1100);
  }

  private toggleChat(open: boolean): void {
    this.chatOpen = open;
    this.chatBarEl.classList.toggle('hidden', !open);
    if (open) {
      this.togglePopover(false);
      this.toggleModelPopover(false);
      this.toggleContextPopover(false);
      this.toggleSlashPopover(false);
      this.renderContextChips();
      this.stageEl.classList.add('controls-visible');
      this.updateIgnoreMouse(false);
      this.chatInputEl.focus();
    } else {
      this.toggleModelPopover(false);
      this.toggleContextPopover(false);
      this.toggleSlashPopover(false);
      this.stageEl.classList.remove('controls-visible');
    }
  }

  private togglePopover(open: boolean): void {
    this.popoverOpen = open;
    this.behaviorPopoverEl.classList.toggle('hidden', !open);
    if (open) {
      this.stageEl.classList.add('controls-visible');
      this.updateIgnoreMouse(false);
    }
  }

  private openVisionPreview(shot: ScreenCaptureResult): void {
    this.pendingCapture = shot;
    this.visionPreviewOpen = true;
    this.togglePopover(false);
    this.toggleModelPopover(false);
    this.toggleContextPopover(false);
    this.toggleSlashPopover(false);
    this.visionImgEl.src = shot.dataUrl;
    this.visionMetaEl.textContent =
      shot.mode === 'region'
        ? `区域截图 (${shot.width} × ${shot.height})`
        : `全屏截图 (${shot.width} × ${shot.height})`;
    this.visionPromptEl.value = '帮我识别图中的报错或问题，直接说明原因并给出清晰的修复建议';
    this.visionPreviewEl.classList.remove('hidden');
    this.stageEl.classList.add('controls-visible');
    this.updateIgnoreMouse(false);
    this.visionPromptEl.focus();
    this.visionPromptEl.select();
  }

  private closeVisionPreview(): void {
    this.visionPreviewOpen = false;
    this.pendingCapture = null;
    this.visionPreviewEl.classList.add('hidden');
  }

  private async confirmSendVision(): Promise<void> {
    if (!this.pendingCapture || this.isSending) return;
    const shot = this.pendingCapture;
    const prompt =
      this.visionPromptEl.value.trim() ||
      '帮我识别图中的报错或问题，直接说明原因并给出清晰的修复建议';
    this.closeVisionPreview();

    this.fsm.noteInteraction();
    this.isSending = true;
    this.showBubble('👁️ 正在发送截图给视觉模型分析...', 25000);

    try {
      const reply = await window.petAPI.chatWithImage(this.history, prompt, shot.dataUrl);
      this.history.push(
        { role: 'user', content: `[屏幕截图] ${prompt}`, timestamp: Date.now() },
        { role: 'assistant', content: reply.text, timestamp: Date.now() }
      );
      if (this.history.length > 30) {
        this.history = this.history.slice(-24);
      }
      const badgeText = reply.toolCalls?.[0]?.resultSummary
        ? `👁️ ${reply.toolCalls[0].resultSummary}`
        : '👁️ 屏幕视觉分析';
      const reportInfo =
        reply.reportPath && reply.reportFileName
          ? { path: reply.reportPath, name: reply.reportFileName }
          : undefined;
      if (reportInfo) {
        this.latestReport = reportInfo;
        this.renderContextChips();
      }
      this.showBubble(reply.text, reportInfo ? 14000 : 10000, badgeText, reportInfo);
      this.fsm.reactToMood(reply.mood, reply.action);
      if (this.config.agent?.ttsEnabled) {
        this.speakTts(reply.text);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.showBubble(msg, 7500);
    } finally {
      this.isSending = false;
    }
  }

  private showBubble(
    text: string,
    durationMs = 5200,
    toolBadge?: string,
    reportInfo?: { path: string; name: string }
  ): void {
    this.bubbleEl.innerHTML = '';

    const topBar = document.createElement('div');
    topBar.className = 'bubble-top-bar';
    if (toolBadge) {
      const badge = document.createElement('div');
      badge.className = 'bubble-tool-badge';
      badge.textContent = toolBadge;
      topBar.appendChild(badge);
    } else {
      const spacer = document.createElement('span');
      topBar.appendChild(spacer);
    }
    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'bubble-close-btn';
    closeBtn.title = '收起气泡';
    closeBtn.textContent = '×';
    closeBtn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      this.bubbleEl.classList.add('hidden');
    });
    topBar.appendChild(closeBtn);
    if (toolBadge || text.length > 100 || reportInfo) {
      this.bubbleEl.appendChild(topBar);
    }

    const body = document.createElement('div');
    body.className = 'speech-bubble-body';
    body.textContent = text;
    this.bubbleEl.appendChild(body);

    if (reportInfo) {
      const bar = document.createElement('div');
      bar.className = 'bubble-report-bar';

      const openBtn = document.createElement('button');
      openBtn.type = 'button';
      openBtn.className = 'bubble-report-btn primary';
      openBtn.innerHTML = `${svgIcon('fileText', 12)}<span>${this.escapeHtml(reportInfo.name)}</span>`;
      openBtn.title = `在 VS Code 中打开：${reportInfo.path}`;
      openBtn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        void window.petAPI.openFileInVsCode(reportInfo.path);
      });

      const dirBtn = document.createElement('button');
      dirBtn.type = 'button';
      dirBtn.className = 'bubble-report-btn';
      dirBtn.textContent = '打开目录';
      dirBtn.title = '在文件资源管理器中定位该报告';
      dirBtn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        void window.petAPI.openPathInExplorer(reportInfo.path);
      });

      bar.appendChild(openBtn);
      bar.appendChild(dirBtn);
      this.bubbleEl.appendChild(bar);
    }

    this.bubbleEl.classList.remove('hidden');
    if (this.bubbleTimer) window.clearTimeout(this.bubbleTimer);
    if (durationMs > 0 && !this.bubbleHovered) {
      this.bubbleTimer = window.setTimeout(() => {
        if (!this.bubbleHovered) {
          this.bubbleEl.classList.add('hidden');
        }
      }, durationMs);
    }
  }

  private speakTts(text: string): void {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
    try {
      window.speechSynthesis.cancel();
      const utter = new SpeechSynthesisUtterance(text.replace(/[\u{1F300}-\u{1FAFF}]/gu, ''));
      utter.lang = 'zh-CN';
      utter.rate = 1.05;
      window.speechSynthesis.speak(utter);
    } catch {
      // Ignore speech synthesis errors on platforms without TTS voices
    }
  }

  private async sendChatMessage(rawText: string): Promise<void> {
    this.toggleSlashPopover(false);
    let text = rawText.trim();
    if (!text && this.attachedFiles.length === 0 && !this.attachedClipboardText) return;
    if (this.isSending) return;

    // Built-in default Agent slash commands handled immediately in pet overlay
    const slashMatch = text.match(/^\/([a-zA-Z0-9_-]+)(?:\s+([\s\S]*))?$/);
    if (slashMatch) {
      const cmd = slashMatch[1].toLowerCase();
      if (cmd === 'clear' || cmd === 'new') {
        this.history = [];
        this.chatInputEl.value = '';
        this.showBubble('🧹 已开启一段干净的新对话上下文！', 3200);
        return;
      }
      if (cmd === 'workspace') {
        this.chatInputEl.value = '';
        const chosen = await window.petAPI.pickWorkspaceDir();
        if (chosen) {
          this.showBubble(`📁 已绑定工作区：${chosen.split(/[\\/]/).pop()}`, 3600);
        }
        return;
      }
      if (cmd === 'screen') {
        this.chatInputEl.value = '';
        const shot = await window.petAPI.captureFullScreen();
        this.openVisionPreview(shot);
        return;
      }
      if (cmd === 'snip') {
        this.chatInputEl.value = '';
        const shot = await window.petAPI.startRegionSnip();
        if (shot) this.openVisionPreview(shot);
        return;
      }
      if (cmd === 'skills' || cmd === 'help') {
        this.chatInputEl.value = '';
        this.skills = await window.petAPI.listSkills();
        const enabled = this.skills.filter((s) => s.enabled);
        const skillLines =
          enabled.length > 0
            ? enabled.map((s) => `/${s.name} — ${s.description.slice(0, 36)}`).join('\n')
            : '暂无已启用技能（可在「🪟 工作台 -> 技能库 Skills」添加任意技能目录）';
        this.showBubble(
          `默认指令：/plan、/clear、/compact、/workspace、/screen、/snip、/skills\n\n已启用外部技能（${enabled.length}）：\n${skillLines}`,
          10000,
          '⚡ Agent 指令与技能清单'
        );
        return;
      }
      if (cmd === 'compact') {
        this.chatInputEl.value = '';
        if (this.history.length < 2) {
          this.showBubble('当前对话还很短，不需要压缩哦~', 3200);
          return;
        }
        this.isSending = true;
        this.showBubble('正在压缩对话历史...', 15000);
        try {
          const summary = await window.petAPI.compactHistory(this.history);
          this.history = [{ role: 'assistant', content: `【上下文摘要】${summary}`, timestamp: Date.now() }];
          this.showBubble(`已压缩上下文：\n${summary}`, 7000, '/compact');
        } catch (err) {
          this.showBubble(`压缩失败：${err instanceof Error ? err.message : String(err)}`, 5000);
        } finally {
          this.isSending = false;
        }
        return;
      }
    }

    if (!text) {
      text =
        this.attachedFiles.length > 0
          ? '请帮我分析我附加的文件内容，如果有报错或问题请指出并给出建议。'
          : '请帮我解读或翻译我附加的剪贴板内容。';
    }

    const filePathsToSend = this.attachedFiles.map((f) => f.path);
    const clipToSend = this.attachedClipboardText;
    const effectiveUserText = clipToSend
      ? `${text}\n\n【用户附加的剪贴板内容】\n${clipToSend}`
      : text;

    const petName = this.activeMod?.persona.displayName || '桌宠';
    this.fsm.noteInteraction();
    this.isSending = true;
    this.streamBuffer = '';
    this.chatInputEl.value = '';
    this.attachedFiles = [];
    this.attachedClipboardText = null;
    this.renderContextChips();
    this.showBubble(`${petName}正在通过 OpenCode 思考...`, 20000);

    try {
      const reply = await window.petAPI.chat(
        this.history,
        effectiveUserText,
        filePathsToSend.length > 0 ? filePathsToSend : undefined,
        'pet-overlay-main'
      );
      this.history.push(
        { role: 'user', content: text, timestamp: Date.now() },
        { role: 'assistant', content: reply.text, timestamp: Date.now() }
      );
      if (this.history.length > 30) {
        this.history = this.history.slice(-24);
      }

      const usedTools = reply.toolCalls ?? [];
      const badgeParts: string[] = [];
      if (reply.skillUsed) {
        badgeParts.push(`/${reply.skillUsed}`);
      }
      if (usedTools.length > 0) {
        badgeParts.push(
          usedTools.map((t) => `${t.toolName}${t.ok ? '' : ' (异常)'}`).join(' → ')
        );
      }
      const badgeText = badgeParts.length > 0 ? badgeParts.join(' · ') : undefined;
      const reportInfo =
        reply.reportPath && reply.reportFileName
          ? { path: reply.reportPath, name: reply.reportFileName }
          : undefined;
      if (reportInfo) {
        this.latestReport = reportInfo;
        this.renderContextChips();
      }
      const bubbleMs = reportInfo ? 14000 : usedTools.length > 0 ? 9000 : 6800;
      this.showBubble(reply.text, bubbleMs, badgeText, reportInfo);
      this.fsm.reactToMood(reply.mood, reply.action);
      if (this.config.agent?.ttsEnabled) {
        this.speakTts(reply.text);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.showBubble(msg, 6500);
    } finally {
      this.isSending = false;
    }
  }

  private async toggleVoiceRecording(): Promise<void> {
    if (!this.recorder.isRecording()) {
      try {
        await this.recorder.start();
        this.micBtnEl.classList.add('recording');
        this.micBtnEl.innerHTML = svgIcon('square', 13);
        this.showBubble('正在聆听，再次点击结束识别。', 12000);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        this.showBubble(`麦克风启动失败：${msg}`, 5000);
      }
      return;
    }

    this.micBtnEl.classList.remove('recording');
    this.micBtnEl.innerHTML = svgIcon('mic', 14);
    this.showBubble('正在识别语音...', 12000);

    try {
      const { buffer, mimeType } = await this.recorder.stop();
      const recognized = await window.petAPI.transcribeAudio(buffer, mimeType);
      if (!recognized) {
        this.showBubble('好像没听清楚呢，再说一遍好不好？', 4000);
        return;
      }
      await this.sendChatMessage(recognized);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.showBubble(msg, 6000);
    }
  }

  private renderPetPermissionCard(): void {
    const req = this.pendingPerm;
    if (!req) {
      this.petPermCardEl.classList.add('hidden');
      this.petPermCardEl.innerHTML = '';
      return;
    }
    this.petPermCardEl.classList.remove('hidden');
    const resText = req.resources.join('\n') || '(无目标参数)';
    this.petPermCardEl.innerHTML = `
      <div class="pet-perm-head">
        <span class="opt-title-ic">${statusDot('warn')}<span>APPROVAL · ${this.escapeHtml(req.action)}</span></span>
        <span>WAITING</span>
      </div>
      ${req.message ? `<div class="pet-perm-msg">${this.escapeHtml(req.message)}</div>` : ''}
      <pre class="perm-card-res">${this.escapeHtml(resText.slice(0, 260))}</pre>
      <div class="pet-perm-actions">
        <button type="button" class="perm-dark-btn reject" data-pet-perm="reject">拒绝</button>
        <button type="button" class="perm-dark-btn" data-pet-perm="always">信任本会话</button>
        <button type="button" class="split-btn on-dark xs" data-pet-perm="once">
          <span class="sb-part">允许</span>
          <span class="sb-part dot">本次</span>
        </button>
      </div>
    `;
    this.petPermCardEl.querySelectorAll('[data-pet-perm]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const decision = (btn as HTMLElement).dataset.petPerm as 'once' | 'always' | 'reject';
        await window.petAPI.replyPermission(
          req.sessionID,
          req.requestID,
          decision,
          decision === 'reject' ? '用户在桌宠悬浮窗拒绝了该操作' : undefined
        );
        this.pendingPerm = null;
        this.renderPetPermissionCard();
      });
    });
  }

  private startLoop(): void {
    const frameInterval = 1000 / 30;
    let accumulator = 0;
    this.lastTickTime = performance.now();

    const loop = (now: number) => {
      const dt = Math.max(0, Math.min(100, now - this.lastTickTime));
      this.lastTickTime = now;
      accumulator += dt;

      if (accumulator >= frameInterval) {
        this.fsm.tick(accumulator);
        accumulator = 0;
      }

      this.rafId = requestAnimationFrame(loop);
    };

    this.rafId = requestAnimationFrame(loop);
  }

  dispose(): void {
    cancelAnimationFrame(this.rafId);
    if (this.telemetryTimer) {
      window.clearInterval(this.telemetryTimer);
      this.telemetryTimer = null;
    }
    this.renderer.dispose();
  }
}
