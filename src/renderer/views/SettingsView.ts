import {
  AgentDashboardPayload,
  AgentEngineType,
  AgentToolCallingMode,
  AIModelProfile,
  AppConfig,
  ASRProviderType,
  AttachedContextFile,
  BrowserEngineType,
  ChatMessage,
  ConversationMessage,
  ConversationSession,
  LoadedMod,
  LocalAsrStatus,
  LocalModelEntry,
  LocalRuntimeType,
  LocalServerStatus,
  MemoryCategory,
  OpenCodeStatus,
  PendingPermissionRequest,
  PlatformInfo,
  SecurityMode,
  ShortcutActionId,
  SkillEntry,
  WhitelistEntry
} from '../../shared/types';
import { VoiceRecorder } from '../engine/VoiceRecorder';
import {
  escapeHtml,
  filterSlashOptions,
  getAllSlashOptions,
  renderSafeMarkdown
} from '../utils/slashCommands';
import { IconName, statusDot, svgIcon } from '../utils/icons';
import {
  AsciiDissolveTransition,
  installKineticButtonDelegation,
  OrbitalFieldCanvas,
  spinOdometer
} from '../utils/kineticEffects';

type StudioTabId =
  | 'chat'
  | 'skills'
  | 'models'
  | 'safety'
  | 'pet'
  | 'memory'
  | 'traces';

const RUNTIME_DEFAULTS: Record<LocalRuntimeType, { label: string; url: string; model: string }> = {
  koboldcpp: { label: 'KoboldCpp (默认 5001)', url: 'http://127.0.0.1:5001/v1', model: 'koboldcpp' },
  ollama: { label: 'Ollama (默认 11434)', url: 'http://127.0.0.1:11434/v1', model: 'qwen3:4b' },
  lmstudio: { label: 'LM Studio (默认 1234)', url: 'http://127.0.0.1:1234/v1', model: 'local-model' },
  llamacpp: { label: 'llama.cpp server (默认 8080)', url: 'http://127.0.0.1:8080/v1', model: 'local-gguf' },
  'openai-api': { label: '自定义本地 OpenAI 接口', url: 'http://127.0.0.1:8000/v1', model: 'local-model' }
};

const NAV_ITEMS: Array<{ id: StudioTabId; idx: string; icon: IconName; label: string }> = [
  { id: 'chat', idx: '01', icon: 'message', label: '对话' },
  { id: 'skills', idx: '02', icon: 'blocks', label: '技能库' },
  { id: 'models', idx: '03', icon: 'cpu', label: '模型与语音' },
  { id: 'safety', idx: '04', icon: 'shield', label: '工作区与安全' },
  { id: 'pet', idx: '05', icon: 'sliders', label: '桌宠与快捷键' },
  { id: 'memory', idx: '06', icon: 'bookmark', label: '记忆与提醒' },
  { id: 'traces', idx: '07', icon: 'activity', label: '工具日志' }
];

const SHORTCUT_ITEMS: Array<{ action: ShortcutActionId; label: string }> = [
  { action: 'toggleChat', label: '唤出桌宠对话输入框' },
  { action: 'toggleVoice', label: '开始 / 结束麦克风语音识别' },
  { action: 'captureScreen', label: '一键全屏截取识错（带预览确认）' },
  { action: 'snipScreen', label: '交互式框选区域截图识错' },
  { action: 'clipboardAssist', label: '一键解读 / 翻译剪贴板内容' },
  { action: 'openSettings', label: '打开 DragonPet Studio 工作台' },
  { action: 'toggleTelemetry', label: '显示 / 隐藏悬浮 CPU 内存监测条' },
  { action: 'toggleClickThrough', label: '切换桌宠鼠标穿透锁定' }
];

export class SettingsView {
  private readonly root: HTMLElement;
  private config: AppConfig;
  private mods: LoadedMod[];
  private platformInfo: PlatformInfo;

  private activeTab: StudioTabId = 'chat';
  private inspectorOpen = true;
  private conversations: ConversationSession[] = [];
  private activeSessionId = '';
  private skills: SkillEntry[] = [];
  private agentDashboard: AgentDashboardPayload | null = null;
  private openCodeStatus: OpenCodeStatus | null = null;
  private pendingPermissions: PendingPermissionRequest[] = [];
  private localAsrStatus: LocalAsrStatus | null = null;
  private serverStatus: LocalServerStatus = {
    running: false,
    starting: false,
    entryId: null,
    baseUrl: null,
    pid: null,
    message: '未启动本地推理进程'
  };

  // Composer state
  private isSending = false;
  private liveStatusText = '';
  private streamingText = '';
  private attachedFiles: AttachedContextFile[] = [];
  private attachedClipboardText: string | null = null;
  private pendingImageDataUrl: string | null = null;
  private composerPopup: 'none' | 'context' | 'model' | 'slash' = 'none';
  private recorder = new VoiceRecorder();

  // Form edit states
  private addLocalFormVisible = false;
  private editingWhitelistId: string | null = null;
  private editingAiProfileId: string | null = null;
  private lastDiscoveredModels: string[] = [];
  private recordingShortcutAction: ShortcutActionId | null = null;
  private keyRecorderHandler: ((ev: KeyboardEvent) => void) | null = null;
  private portalIris: AsciiDissolveTransition | null = null;
  private orbitalCanvas: OrbitalFieldCanvas | null = null;

  constructor(
    root: HTMLElement,
    initData: {
      config: AppConfig;
      mods: LoadedMod[];
      platformInfo: PlatformInfo;
    }
  ) {
    this.root = root;
    this.config = initData.config;
    this.mods = initData.mods;
    this.platformInfo = initData.platformInfo;
  }

  mount(): void {
    document.body.classList.add('studio-body');
    installKineticButtonDelegation(this.root);
    this.renderShell();
    this.subscribeEvents();
    void this.loadInitialAsyncData();
  }

  private disposeOrbital(): void {
    if (this.orbitalCanvas) {
      this.orbitalCanvas.dispose();
      this.orbitalCanvas = null;
    }
  }

  private navigateToTab(nextTab: StudioTabId, skipIris = false): void {
    this.cancelShortcutRecording();
    this.composerPopup = 'none';
    const meta = NAV_ITEMS.find((n) => n.id === nextTab);
    if (skipIris || !this.portalIris || this.activeTab === nextTab) {
      this.activeTab = nextTab;
      this.renderSidebar(true);
      this.renderHeaderMeta();
      this.renderMainContent();
      return;
    }
    // Glide sidebar obsidian pill immediately on click for crisp tactile response
    this.activeTab = nextTab;
    this.renderSidebar(true);
    this.renderHeaderMeta();
    this.portalIris.run(meta ? `${meta.idx} ${meta.label}` : nextTab, () => {
      this.renderMainContent();
    });
  }

  private async loadInitialAsyncData(): Promise<void> {
    const [convs, skills, dash, localSt, asrSt, ocSt] = await Promise.all([
      window.petAPI.listConversations(),
      window.petAPI.listSkills(),
      window.petAPI.getAgentDashboard(),
      window.petAPI.getLocalServerStatus(),
      window.petAPI.getLocalAsrStatus(),
      window.petAPI.getOpenCodeStatus()
    ]);

    this.conversations = convs;
    this.skills = skills;
    this.agentDashboard = dash;
    this.openCodeStatus = ocSt ?? dash.openCodeStatus ?? null;
    this.pendingPermissions = dash.pendingPermissions ?? [];
    this.serverStatus = localSt;
    this.localAsrStatus = asrSt;

    if (this.conversations.length > 0) {
      this.activeSessionId = this.conversations[0].id;
    } else {
      this.createFreshSession(false);
    }

    this.renderSidebar();
    this.renderMainContent();
    this.renderInspector();
  }

  private subscribeEvents(): void {
    window.petAPI.onStateUpdated(({ config, mods }) => {
      this.config = config;
      this.mods = mods;
      this.renderHeaderMeta();
      this.renderInspector();
      if (this.activeTab === 'chat') {
        this.renderComposerChips();
        this.updateComposerModelLabel();
      } else if (this.activeTab === 'pet') {
        this.renderMainContent();
      } else if (this.activeTab === 'safety') {
        this.renderWhitelistItems();
        this.renderSearchDirs();
      } else if (this.activeTab === 'models') {
        this.renderAiProfiles();
        this.renderLocalModels();
      }
    });

    window.petAPI.onLocalServerStatus((status) => {
      this.serverStatus = status;
      this.renderLocalStatusBar();
      this.renderLocalModels();
    });

    window.petAPI.onAgentDashboardUpdated((payload) => {
      this.agentDashboard = payload;
      this.skills = payload.skills ?? this.skills;
      if (payload.openCodeStatus) this.openCodeStatus = payload.openCodeStatus;
      if (payload.pendingPermissions) this.pendingPermissions = payload.pendingPermissions;
      this.renderInspector();
      this.renderPermissionBanner();
      if (this.activeTab === 'skills') this.renderMainContent();
      if (this.activeTab === 'memory') this.renderMemoryAndReminders();
      if (this.activeTab === 'traces') this.renderTraceList();
      if (this.activeTab === 'pet') this.renderShortcutList();
    });

    window.petAPI.onOpenCodeStatus((st) => {
      this.openCodeStatus = st;
      this.renderHeaderMeta();
      this.renderInspector();
      const badge = document.getElementById('oc-safety-status');
      if (badge) {
        badge.textContent = st.message;
        badge.className = `st-status-bar ${st.running ? 'green' : ''}`;
      }
    });

    window.petAPI.onPermissionAsked((req) => {
      if (!this.pendingPermissions.some((p) => p.requestID === req.requestID)) {
        this.pendingPermissions.push(req);
      }
      this.renderPermissionBanner();
      this.toast(`待审批操作：${req.action}`);
    });

    window.petAPI.onPermissionReplied(({ requestID }) => {
      this.pendingPermissions = this.pendingPermissions.filter((p) => p.requestID !== requestID);
      this.renderPermissionBanner();
    });

    window.petAPI.onChatStream((ev) => {
      if (!this.isSending) return;
      if (ev.kind === 'delta' && ev.text) {
        this.streamingText += ev.text;
        const preview = document.getElementById('studio-stream-preview');
        if (preview) {
          preview.innerHTML = renderSafeMarkdown(this.streamingText);
          const scrollArea = document.getElementById('studio-chat-scroll');
          if (scrollArea) scrollArea.scrollTop = scrollArea.scrollHeight;
        }
      }
    });

    window.petAPI.onAgentStatus((ev) => {
      if (!this.isSending) return;
      this.liveStatusText = ev.label;
      const el = document.getElementById('studio-live-status');
      if (el) el.textContent = ev.label;
    });
  }

  private getActiveSession(): ConversationSession {
    let found = this.conversations.find((c) => c.id === this.activeSessionId);
    if (!found) {
      found = this.createFreshSession(false);
    }
    return found;
  }

  private createFreshSession(switchTab = true): ConversationSession {
    const now = Date.now();
    const session: ConversationSession = {
      id: `conv-${now.toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
      title: '新对话',
      workspaceDir: this.config.agent.activeWorkspaceDir || '',
      createdAt: now,
      updatedAt: now,
      messages: []
    };
    this.conversations.unshift(session);
    this.activeSessionId = session.id;
    if (switchTab) {
      const apply = () => {
        this.activeTab = 'chat';
        this.renderSidebar();
        this.renderMainContent();
        this.renderInspector();
      };
      if (this.portalIris) {
        this.portalIris.run('NEW SESSION', apply);
      } else {
        apply();
      }
    }
    return session;
  }

  private renderShell(): void {
    this.root.innerHTML = `
      <div class="studio-app">
        <aside class="studio-sidebar">
          <div class="studio-brand">
            <div class="studio-logo">DP</div>
            <div class="studio-brand-text">
              <strong>DragonPet Studio</strong>
              <span>OPENCODE 2.6.6</span>
            </div>
          </div>
          <button class="split-btn full-w" id="studio-new-chat" type="button">
            <span class="sb-part">${svgIcon('plus', 13)}</span>
            <span class="sb-part dot"><span class="scramble-lbl">新建对话</span></span>
          </button>
          <nav class="studio-nav" id="studio-nav"></nav>
          <div class="studio-section-label">
            <span>RECENT</span>
            <span>最近对话</span>
          </div>
          <div class="studio-conv-list" id="studio-conv-list"></div>
          <div class="studio-sidebar-foot">
            <span class="studio-foot-pill" id="studio-foot-mod">运行中</span>
          </div>
        </aside>

        <main class="studio-main">
          <header class="studio-topbar">
            <div class="studio-breadcrumb">
              <span class="crumb-ws" id="crumb-ws">全局桌面</span>
              <span class="crumb-sep">/</span>
              <strong class="crumb-title" id="crumb-title">对话</strong>
            </div>
            <div class="studio-cmd-pill" id="studio-cmd-pill">
              <div class="cmd-pill-row">
                <span class="cmd-pill-brand" id="cmd-pill-engine">${statusDot('ok')}<span>OPENCODE 2.6.6</span></span>
                <span id="cmd-pill-mode">APPROVAL</span>
              </div>
              <div class="cmd-pill-ticker tabular-nums" id="cmd-pill-ticker">DESKTOP AGENT · READY</div>
            </div>
            <div class="studio-topbar-actions">
              <span class="studio-toast" id="save-toast"></span>
              <button class="st-btn ghost sm" id="top-pick-ws" type="button">${svgIcon('folder', 13)}<span>工作区</span></button>
              <button class="st-btn ghost sm" id="top-toggle-inspector" type="button" title="展开或收起右侧摘要栏">${svgIcon('panelRight', 13)}<span>摘要</span></button>
            </div>
          </header>
          <div class="studio-viewport" id="studio-viewport">
            <div class="studio-content" id="studio-content"></div>
          </div>
        </main>

        <aside class="studio-inspector" id="studio-inspector"></aside>
      </div>
    `;

    const viewport = document.getElementById('studio-viewport');
    if (viewport) {
      this.portalIris = new AsciiDissolveTransition(viewport);
    }

    document.getElementById('studio-new-chat')?.addEventListener('click', () => {
      this.createFreshSession(true);
    });

    document.getElementById('top-pick-ws')?.addEventListener('click', async () => {
      const chosen = await window.petAPI.pickWorkspaceDir();
      if (chosen) {
        this.toast(`已绑定工作区：${chosen.split(/[\\/]/).pop()}`);
      }
    });

    document.getElementById('top-toggle-inspector')?.addEventListener('click', () => {
      this.inspectorOpen = !this.inspectorOpen;
      document
        .getElementById('studio-inspector')
        ?.classList.toggle('collapsed', !this.inspectorOpen);
    });

    this.renderSidebar();
    this.renderHeaderMeta();
    this.renderMainContent();
    this.renderInspector();
  }

  private initSidebarNav(navEl: HTMLElement): void {
    navEl.innerHTML = '';
    const hoverPill = document.createElement('div');
    hoverPill.className = 'studio-nav-hover-pill';
    hoverPill.id = 'studio-nav-hover-pill';
    const activePill = document.createElement('div');
    activePill.className = 'studio-nav-pill';
    activePill.id = 'studio-nav-pill';
    navEl.appendChild(hoverPill);
    navEl.appendChild(activePill);

    for (const item of NAV_ITEMS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.dataset.navId = item.id;
      btn.className = `studio-nav-item ${this.activeTab === item.id ? 'active' : ''}`;
      btn.innerHTML = `<span class="nav-idx tabular-nums"><span class="nav-idx-inner">${item.idx}</span></span><span class="nav-ic">${svgIcon(item.icon, 14)}</span><span class="nav-lbl">${item.label}</span><span class="nav-count tabular-nums hidden" data-nav-badge="${item.id}"></span>`;
      btn.addEventListener('click', () => {
        this.navigateToTab(item.id);
      });
      btn.addEventListener('pointerenter', () => {
        if (this.activeTab === item.id) {
          hoverPill.classList.remove('visible');
          return;
        }
        hoverPill.style.height = `${btn.offsetHeight}px`;
        hoverPill.style.transform = `translate3d(0, ${btn.offsetTop}px, 0)`;
        hoverPill.classList.add('visible');
      });
      navEl.appendChild(btn);
    }

    navEl.addEventListener('pointerleave', () => {
      hoverPill.classList.remove('visible');
    });
  }

  private renderSidebar(animateKick = false): void {
    const navEl = document.getElementById('studio-nav');
    if (navEl) {
      if (!navEl.querySelector('#studio-nav-pill')) {
        this.initSidebarNav(navEl);
      }
      const activePill = document.getElementById('studio-nav-pill');
      const hoverPill = document.getElementById('studio-nav-hover-pill');
      const enabledSkillCount = this.skills.filter((s) => s.enabled).length;

      navEl.querySelectorAll<HTMLButtonElement>('.studio-nav-item').forEach((btn) => {
        const id = btn.dataset.navId as StudioTabId;
        const isActive = this.activeTab === id;
        const wasActive = btn.classList.contains('active');
        btn.classList.toggle('active', isActive);

        if (animateKick && isActive && !wasActive) {
          btn.classList.remove('slot-kick');
          void btn.offsetWidth;
          btn.classList.add('slot-kick');
        }

        if (id === 'skills') {
          const badgeEl = btn.querySelector<HTMLElement>('[data-nav-badge="skills"]');
          if (badgeEl) {
            badgeEl.textContent = String(enabledSkillCount);
            badgeEl.classList.toggle('hidden', this.skills.length === 0);
          }
        }

        if (isActive && activePill) {
          activePill.style.height = `${btn.offsetHeight || 33}px`;
          activePill.style.transform = `translate3d(0, ${btn.offsetTop}px, 0)`;
          hoverPill?.classList.remove('visible');
        }
      });
    }

    const convEl = document.getElementById('studio-conv-list');
    if (convEl) {
      convEl.innerHTML = '';
      for (const c of this.conversations) {
        const isActive = this.activeTab === 'chat' && c.id === this.activeSessionId;
        const row = document.createElement('div');
        row.className = `studio-conv-item ${isActive ? 'active' : ''}`;
        const timeAgo = this.formatRelativeTime(c.updatedAt);
        row.innerHTML = `
          <button type="button" class="conv-open-btn">
            <span class="conv-title">${escapeHtml(c.title || '新对话')}</span>
            <span class="conv-sub tabular-nums">${escapeHtml(timeAgo)} · ${c.messages.length} 条</span>
          </button>
          <button type="button" class="conv-del-btn" title="删除会话">${svgIcon('x', 13)}</button>
        `;
        row.querySelector('.conv-open-btn')?.addEventListener('click', () => {
          const sameConv = this.activeTab === 'chat' && this.activeSessionId === c.id;
          if (sameConv) return;
          const apply = () => {
            this.activeSessionId = c.id;
            this.activeTab = 'chat';
            this.renderSidebar();
            this.renderHeaderMeta();
            this.renderMainContent();
            this.renderInspector();
          };
          if (this.portalIris) {
            this.portalIris.run(c.title || 'SESSION', apply);
          } else {
            apply();
          }
        });
        row.querySelector('.conv-del-btn')?.addEventListener('click', async (ev) => {
          ev.stopPropagation();
          this.conversations = await window.petAPI.deleteConversation(c.id);
          if (this.activeSessionId === c.id) {
            if (this.conversations.length > 0) {
              this.activeSessionId = this.conversations[0].id;
            } else {
              this.createFreshSession(false);
            }
          }
          this.renderSidebar();
          if (this.activeTab === 'chat') this.renderMainContent();
        });
        convEl.appendChild(row);
      }
    }

    const activeMod =
      this.mods.find((m) => m.manifest.id === this.config.activeModId) ?? this.mods[0];
    const footEl = document.getElementById('studio-foot-mod');
    if (footEl && activeMod) {
      footEl.innerHTML = `${statusDot(this.openCodeStatus?.running ? 'ok' : 'idle')}<span>${escapeHtml(activeMod.persona.displayName)} · ${escapeHtml(this.getActiveModelShortName())}</span>`;
    }
  }

  private renderHeaderMeta(): void {
    const ws = this.config.agent?.activeWorkspaceDir || '';
    const wsEl = document.getElementById('crumb-ws');
    if (wsEl) {
      wsEl.textContent = ws ? ws.split(/[\\/]/).pop() || ws : '全局桌面';
      wsEl.title = ws || '点击右侧按钮绑定当前工作区文件夹';
    }
    const titleEl = document.getElementById('crumb-title');
    if (titleEl) {
      if (this.activeTab === 'chat') {
        titleEl.textContent = this.getActiveSession().title || '新对话';
      } else {
        titleEl.textContent =
          NAV_ITEMS.find((n) => n.id === this.activeTab)?.label || '设置';
      }
    }

    const engEl = document.getElementById('cmd-pill-engine');
    const modeEl = document.getElementById('cmd-pill-mode');
    const tickerEl = document.getElementById('cmd-pill-ticker');
    const isLegacy = this.config.agent.engine === 'legacy';
    const isRunning = Boolean(this.openCodeStatus?.running);
    const modeTxt =
      this.config.agent.securityMode === 'conservative-draft' ? 'DRAFT ONLY' : 'APPROVAL';
    if (engEl) {
      const dotTone = isLegacy ? 'idle' : isRunning ? 'ok' : this.openCodeStatus?.starting ? 'warn' : 'idle';
      const engLabel = isLegacy
        ? 'LEGACY ENGINE'
        : `OPENCODE ${this.openCodeStatus?.version || '2.6.6'}`;
      engEl.innerHTML = `${statusDot(dotTone)}<span>${escapeHtml(engLabel)}</span>`;
    }
    if (modeEl) {
      modeEl.textContent = modeTxt;
    }
    if (tickerEl) {
      const enabledSkills = this.skills.filter((s) => s.enabled).length;
      const modelShort = this.getActiveModelShortName();
      const wsName = ws ? ws.split(/[\\/]/).pop() || ws : 'GLOBAL DESKTOP';
      const asrLabel = this.config.asr.provider !== 'whisper-api' ? 'LOCAL ASR' : 'WHISPER';
      const line = `${modelShort} · ${enabledSkills} SKILLS · ${asrLabel} · ${wsName} · 28 UNIFIED TOOLS`;
      if (tickerEl.dataset.tickerLine !== line) {
        tickerEl.dataset.tickerLine = line;
        const esc = escapeHtml(line);
        tickerEl.innerHTML = `<span class="cmd-ticker-track"><span class="cmd-ticker-seg">${esc}</span><span class="cmd-ticker-seg" aria-hidden="true">${esc}</span></span>`;
      }
    }
  }

  private renderInspector(): void {
    const el = document.getElementById('studio-inspector');
    if (!el) return;
    el.classList.toggle('collapsed', !this.inspectorOpen);

    const snap = this.agentDashboard?.systemSnapshot;
    const traces = (this.agentDashboard?.traces ?? []).slice(0, 5);
    const session = this.getActiveSession();
    const reports = session.messages
      .filter((m) => Boolean(m.reportPath))
      .map((m) => ({ path: m.reportPath!, name: m.reportFileName || '解析报告.md' }));
    const ws = this.config.agent?.activeWorkspaceDir || '';
    const enabledSkills = this.skills.filter((s) => s.enabled);

    el.innerHTML = `
      <div class="insp-header">
        <div class="insp-header-title">
          <strong>TELEMETRY</strong>
          <span>LIVE WORKSPACE RECEIPT</span>
        </div>
        <button class="st-btn ghost xs icon-only" id="insp-refresh" type="button" title="刷新状态">${svgIcon('refresh', 13)}</button>
      </div>

      <div class="insp-block">
        <div class="insp-label-row"><span>01 / RESOURCES</span><span>HOST</span></div>
        <div class="insp-metrics">
          <div class="insp-metric-card">
            <span>CPU</span>
            <strong class="tabular-nums">${snap ? `${snap.cpuPercent.toFixed(1)}%` : '--'}</strong>
          </div>
          <div class="insp-metric-card">
            <span>MEM</span>
            <strong class="tabular-nums">${snap ? `${snap.memoryUsedPercent.toFixed(1)}%` : '--'}</strong>
          </div>
        </div>
        <div class="insp-meta-line tabular-nums">
          ${snap ? `${snap.memoryUsedGb} / ${snap.memoryTotalGb} GB · UP ${snap.uptimeHours}H` : 'SAMPLING...'}
        </div>
      </div>

      <div class="insp-block">
        <div class="insp-label-row"><span>02 / RUNTIME</span><span>STATUS</span></div>
        <div class="receipt-box">
          <div class="insp-kv">
            <span>内核</span>
            <span class="insp-kv-dots"></span>
            <strong class="insp-status-val">${
              this.config.agent.engine === 'legacy'
                ? `${statusDot('idle')}<span>内置引擎</span>`
                : this.openCodeStatus?.running
                  ? `${statusDot('ok')}<span class="tabular-nums">v${escapeHtml(this.openCodeStatus.version || '2.6.6')}</span>`
                  : this.openCodeStatus?.starting
                    ? `${statusDot('warn')}<span>启动中</span>`
                    : `${statusDot('idle')}<span>未运行</span>`
            }</strong>
          </div>
          <div class="insp-kv">
            <span>策略</span>
            <span class="insp-kv-dots"></span>
            <strong>${this.config.agent.securityMode === 'conservative-draft' ? '保守草稿' : '工作区审批'}</strong>
          </div>
          <div class="insp-kv">
            <span>模型</span>
            <span class="insp-kv-dots"></span>
            <strong>${escapeHtml(this.getActiveModelShortName())}</strong>
          </div>
          <div class="insp-kv">
            <span>语音</span>
            <span class="insp-kv-dots"></span>
            <strong>${this.config.asr.provider !== 'whisper-api' ? 'SenseVoice' : 'Whisper'}</strong>
          </div>
          <div class="insp-kv">
            <span>工作区</span>
            <span class="insp-kv-dots"></span>
            <strong title="${escapeHtml(ws)}">${escapeHtml(ws ? ws.split(/[\\/]/).pop() || ws : '未绑定')}</strong>
          </div>
          <div class="insp-kv">
            <span>技能</span>
            <span class="insp-kv-dots"></span>
            <strong class="tabular-nums">${enabledSkills.length} ACTIVE</strong>
          </div>
        </div>
        <button class="st-btn ghost xs full-w" id="insp-restart-oc" type="button">${svgIcon('refresh', 12)}<span>重启内核</span></button>
      </div>

      <div class="insp-block">
        <div class="insp-label-row"><span>03 / REPORTS</span><span>MD</span></div>
        <div class="insp-list" id="insp-reports">
          ${
            reports.length > 0
              ? reports
                  .map(
                    (r) =>
                      `<button type="button" class="insp-link-row" data-open-path="${escapeHtml(r.path)}">${svgIcon('fileText', 12)}<span>${escapeHtml(r.name)}</span></button>`
                  )
                  .join('')
              : '<div class="insp-empty">暂无生成报告</div>'
          }
        </div>
        <button class="st-btn ghost xs full-w" id="insp-open-drafts" type="button">${svgIcon('folder', 12)}<span>打开草稿目录</span></button>
      </div>

      <div class="insp-block">
        <div class="insp-label-row"><span>04 / TRACE FEED</span><span>LIVE</span></div>
        <div class="insp-terminal">
          ${
            traces.length > 0
              ? traces
                  .map(
                    (t) =>
                      `<div class="insp-trace-row"><span class="insp-trace-name">${statusDot(t.ok ? 'ok' : 'err')}<span>${escapeHtml(t.toolName)}</span></span><small class="tabular-nums">${t.durationMs}ms</small></div>`
                  )
                  .join('')
              : '<div class="insp-empty">$ awaiting tool calls...</div>'
          }
        </div>
      </div>
    `;

    el.querySelector('#insp-refresh')?.addEventListener('click', async () => {
      this.agentDashboard = await window.petAPI.getAgentDashboard();
      this.renderInspector();
    });
    el.querySelector('#insp-open-drafts')?.addEventListener('click', () => {
      void window.petAPI.openDraftsFolder();
    });
    el.querySelector('#insp-restart-oc')?.addEventListener('click', async () => {
      this.toast('正在重启 OpenCode 2.6.6 内核...');
      this.openCodeStatus = await window.petAPI.restartOpenCode();
      this.renderInspector();
      this.toast(this.openCodeStatus.message);
    });
    el.querySelectorAll('[data-open-path]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const p = (btn as HTMLElement).dataset.openPath;
        if (p) void window.petAPI.openFileInVsCode(p);
      });
    });
  }

  private renderMainContent(): void {
    this.disposeOrbital();
    const container = document.getElementById('studio-content');
    if (!container) return;
    this.renderHeaderMeta();

    switch (this.activeTab) {
      case 'chat':
        this.renderChatWorkspace(container);
        break;
      case 'skills':
        this.renderSkillsView(container);
        break;
      case 'models':
        this.renderModelsView(container);
        break;
      case 'safety':
        this.renderSafetyView(container);
        break;
      case 'pet':
        this.renderPetAndShortcutsView(container);
        break;
      case 'memory':
        this.renderMemoryView(container);
        break;
      case 'traces':
        this.renderTracesView(container);
        break;
    }
  }

  /* ===================== TAB 1: STUDIO CHAT WORKSPACE ===================== */

  private renderChatWorkspace(container: HTMLElement): void {
    const session = this.getActiveSession();
    container.innerHTML = `
      <div class="chat-workspace">
        <div class="chat-scroll-area" id="studio-chat-scroll">
          <div class="chat-stream" id="studio-chat-stream"></div>
        </div>
        <div class="composer-dock">
          <div class="perm-approval-dock hidden" id="studio-perm-dock"></div>
          <div class="composer-shell">
            <div class="composer-popup hidden" id="studio-composer-popup"></div>
            <div class="composer-chips hidden" id="studio-composer-chips"></div>
            <textarea
              id="studio-composer-input"
              class="composer-textarea"
              rows="2"
              placeholder="输入问题，或键入 / 调用技能与指令（如 /plan、/screen）"
            ></textarea>
            <div class="composer-toolbar">
              <div class="composer-toolbar-left">
                <button class="comp-icon-btn" id="comp-plus-btn" type="button" title="添加上下文或工作区">${svgIcon('plus', 15)}</button>
                <button class="comp-pill-btn" id="comp-skill-btn" type="button" title="选择技能或斜杠指令">${svgIcon('slash', 13)}<span>技能与指令</span></button>
                <button class="comp-pill-btn" id="comp-model-btn" type="button" title="切换云端或本地模型">
                  <span>${escapeHtml(this.getActiveModelShortName())}</span>${svgIcon('chevronDown', 13)}
                </button>
              </div>
              <div class="composer-toolbar-right">
                <span class="comp-mode-tag">${
                  this.config.agent.engine === 'legacy'
                    ? '内置引擎'
                    : this.config.agent.securityMode === 'conservative-draft'
                      ? 'OpenCode · 保守草稿'
                      : 'OpenCode · 工作区审批'
                }</span>
                <button class="comp-icon-btn" id="comp-mic-btn" type="button" title="离线 SenseVoice 语音输入">${svgIcon('mic', 14)}</button>
                <button class="comp-send-btn" id="comp-send-btn" type="button" title="发送 (Enter)"><span>发送</span>${svgIcon('arrowUp', 13)}</button>
              </div>
            </div>
          </div>
        </div>
      </div>
    `;

    this.renderChatStream(session);
    this.renderComposerChips();
    this.renderPermissionBanner();
    this.bindChatEvents();
  }

  private renderPermissionBanner(): void {
    const dock = document.getElementById('studio-perm-dock');
    if (!dock) return;
    if (this.pendingPermissions.length === 0) {
      dock.classList.add('hidden');
      dock.innerHTML = '';
      return;
    }

    dock.classList.remove('hidden');
    dock.innerHTML = '';
    for (const req of this.pendingPermissions) {
      const card = document.createElement('div');
      card.className = 'perm-approval-card';
      const resText = req.resources.length ? req.resources.join('\n') : '(无具体目标参数)';
      card.innerHTML = `
        <div class="perm-ticket-main">
          <div class="perm-card-head">
            <div class="perm-card-title">${statusDot('warn')}<span>APPROVAL · 工作区变更</span><code>${escapeHtml(req.action)}</code></div>
            <span>WAITING</span>
          </div>
          ${req.message ? `<div class="perm-ticket-msg">${escapeHtml(req.message)}</div>` : ''}
          <pre class="perm-card-res">${escapeHtml(resText)}</pre>
        </div>
        <div class="perm-ticket-side">
          <div class="perm-card-actions">
            <button type="button" class="split-btn on-dark sm full-w" data-perm="once">
              <span class="sb-part">${svgIcon('check', 12)}</span>
              <span class="sb-part dot">允许本次</span>
            </button>
            <div class="perm-side-row">
              <button type="button" class="perm-dark-btn" data-perm="always">信任本会话</button>
              <button type="button" class="perm-dark-btn reject" data-perm="reject">拒绝</button>
            </div>
          </div>
        </div>
      `;
      card.querySelectorAll('[data-perm]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const decision = (btn as HTMLElement).dataset.perm as 'once' | 'always' | 'reject';
          await window.petAPI.replyPermission(
            req.sessionID,
            req.requestID,
            decision,
            decision === 'reject' ? '用户在 DragonPet Studio 中拒绝了该操作' : undefined
          );
          this.pendingPermissions = this.pendingPermissions.filter(
            (p) => p.requestID !== req.requestID
          );
          this.renderPermissionBanner();
        });
      });
      dock.appendChild(card);
    }
  }

  private renderChatStream(session: ConversationSession): void {
    const stream = document.getElementById('studio-chat-stream');
    const scrollArea = document.getElementById('studio-chat-scroll');
    if (!stream) return;

    this.disposeOrbital();

    if (session.messages.length === 0 && !this.isSending) {
      scrollArea?.classList.add('empty-mode');
      const enabledSkillCount = this.skills.filter((s) => s.enabled).length;
      const firstSkill = this.skills.find((s) => s.enabled);
      const isApproval = this.config.agent.securityMode !== 'conservative-draft';
      const initialToolCount = (isApproval ? 28 : 17) + enabledSkillCount;

      stream.innerHTML = `
        <div class="hero-split-stage">
          <div class="hero-left-pane">
            <div class="hero-editorial">
              <span class="hero-eyebrow">FULL-STACK DESKTOP AGENT · OPENCODE 2.6.6</span>
              <h2>把桌宠变成你的本地桌面智能体。</h2>
              <p>键入 <code>/</code> 即可调用内置指令与 <span class="tabular-nums">${enabledSkillCount}</span> 个外部技能；支持屏幕截屏识错、隔离浏览器排错与工作区交互审批。</p>
              <div class="hero-actions">
                <button type="button" class="split-btn" data-starter="/screen">
                  <span class="sb-part"><span class="scramble-lbl">截屏</span></span>
                  <span class="sb-part dot"><span class="scramble-lbl">一键识错</span></span>
                </button>
                <button type="button" class="split-btn soft" id="hero-pick-ws">
                  <span class="sb-part"><span class="scramble-lbl">绑定工作区</span></span>
                </button>
              </div>
            </div>

            <div class="hero-ticket-mini">
              <div class="hero-ticket-odo">
                <span class="hero-ticket-odo-lbl">ACTIVE TOOLS</span>
                <div class="hero-ticket-odo-num" id="hero-odo-num"></div>
                <span class="hero-ticket-odo-lbl tabular-nums" id="hero-odo-sub">${isApproval ? '28 CORE' : '17 SAFE'} + ${enabledSkillCount} SKILL</span>
              </div>
              <div class="hero-ticket-controls">
                <div class="ticket-kicker" id="hero-mode-desc">
                  ${isApproval ? 'WORKTREE WRITE · INTERACTIVE APPROVAL' : 'READ-ONLY · DRAFTS SANDBOX ONLY'}
                </div>
                <div class="seg-switch ${isApproval ? '' : 'is-right'}" id="hero-mode-switch">
                  <span class="seg-thumb"></span>
                  <button type="button" class="seg-opt ${isApproval ? 'active' : ''}" data-sec-mode="workspace-approval">
                    <span class="scramble-lbl">工作区审批</span>
                  </button>
                  <button type="button" class="seg-opt ${!isApproval ? 'active' : ''}" data-sec-mode="conservative-draft">
                    <span class="scramble-lbl">保守草稿</span>
                  </button>
                </div>
              </div>
            </div>

            <div class="hero-quick-list">
              <button type="button" class="hero-quick-row" data-starter="/screen">
                <span class="hero-quick-left">
                  <span class="hero-quick-num tabular-nums">01</span>
                  <span class="hero-quick-title">全屏截屏识错 · 自动生成 Markdown 报告</span>
                </span>
                <span class="hero-quick-tag scramble-lbl">/SCREEN</span>
              </button>
              <button type="button" class="hero-quick-row" data-starter="${firstSkill ? `/${escapeHtml(firstSkill.name)} ` : '/plan '}">
                <span class="hero-quick-left">
                  <span class="hero-quick-num tabular-nums">02</span>
                  <span class="hero-quick-title">${firstSkill ? `调用 /${escapeHtml(firstSkill.name)}` : '开启 /plan 分步规划模式'}</span>
                </span>
                <span class="hero-quick-tag scramble-lbl">${firstSkill ? 'SKILL' : '/PLAN'}</span>
              </button>
              <button type="button" class="hero-quick-row" data-starter="帮我在隔离浏览器中打开并检查前端控制台报错：http://localhost:">
                <span class="hero-quick-left">
                  <span class="hero-quick-num tabular-nums">03</span>
                  <span class="hero-quick-title">隔离浏览器排错 · 采集前端 Console 报错</span>
                </span>
                <span class="hero-quick-tag scramble-lbl">BROWSER</span>
              </button>
              <button type="button" class="hero-quick-row" data-starter="帮我看看我电脑现在的 CPU 和内存占用，顺便帮我查一下今天天气">
                <span class="hero-quick-left">
                  <span class="hero-quick-num tabular-nums">04</span>
                  <span class="hero-quick-title">本机资源遥测 · 天气与定时番茄钟提醒</span>
                </span>
                <span class="hero-quick-tag scramble-lbl">SYSTEM</span>
              </button>
            </div>
          </div>

          <div class="hero-right-orbital">
            <canvas id="hero-orbital-canvas"></canvas>
            <div class="orbital-corner-badge">
              <span class="orbital-badge-chip">OPENCODE 2.6.6</span>
              <span class="orbital-badge-sub tabular-nums">${this.openCodeStatus?.running ? 'ENGINE ONLINE' : 'READY'}</span>
            </div>
          </div>
        </div>
      `;

      const odoEl = document.getElementById('hero-odo-num');
      if (odoEl) {
        spinOdometer(odoEl, String(initialToolCount).padStart(2, '0'), true);
      }

      const canvas = document.getElementById('hero-orbital-canvas') as HTMLCanvasElement | null;
      if (canvas) {
        this.orbitalCanvas = new OrbitalFieldCanvas(canvas);
      }

      // Video 3 sliding segmented toggle with live mechanical odometer spin
      const segSwitch = document.getElementById('hero-mode-switch');
      segSwitch?.querySelectorAll<HTMLButtonElement>('[data-sec-mode]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const nextMode = btn.dataset.secMode as SecurityMode;
          const isNextApproval = nextMode !== 'conservative-draft';
          segSwitch.classList.toggle('is-right', !isNextApproval);
          segSwitch.querySelectorAll('.seg-opt').forEach((opt) => {
            opt.classList.toggle('active', (opt as HTMLElement).dataset.secMode === nextMode);
          });
          const count = (isNextApproval ? 28 : 17) + this.skills.filter((s) => s.enabled).length;
          const numEl = document.getElementById('hero-odo-num');
          if (numEl) spinOdometer(numEl, String(count).padStart(2, '0'), true);
          const subEl = document.getElementById('hero-odo-sub');
          if (subEl) {
            subEl.textContent = `${isNextApproval ? '28 CORE' : '17 SAFE'} + ${this.skills.filter((s) => s.enabled).length} SKILL`;
          }
          const descEl = document.getElementById('hero-mode-desc');
          if (descEl) {
            descEl.textContent = isNextApproval
              ? 'WORKTREE WRITE · INTERACTIVE APPROVAL'
              : 'READ-ONLY · DRAFTS SANDBOX ONLY';
          }
          if (this.config.agent.securityMode !== nextMode) {
            this.config = await window.petAPI.updateConfig({
              agent: { ...this.config.agent, securityMode: nextMode }
            });
            this.renderHeaderMeta();
            this.renderInspector();
            this.toast(isNextApproval ? '已切换：工作区交互审批模式' : '已切换：保守草稿模式');
          }
        });
      });

      stream.querySelector('#hero-pick-ws')?.addEventListener('click', async () => {
        const chosen = await window.petAPI.pickWorkspaceDir();
        if (chosen) {
          this.toast(`已绑定工作区：${chosen.split(/[\\/]/).pop()}`);
        }
      });

      stream.querySelectorAll('[data-starter]').forEach((card) => {
        card.addEventListener('click', () => {
          const val = (card as HTMLElement).dataset.starter || '';
          if (val === '/screen') {
            void this.runStudioScreenCapture('fullscreen');
            return;
          }
          const input = document.getElementById('studio-composer-input') as HTMLTextAreaElement | null;
          if (input) {
            input.value = val;
            input.focus();
          }
        });
      });
      return;
    }

    scrollArea?.classList.remove('empty-mode');

    stream.innerHTML = '';
    for (const msg of session.messages) {
      if (msg.role === 'user') {
        const wrap = document.createElement('div');
        wrap.className = 'msg-row user';
        const attHtml = msg.attachedFiles?.length
          ? `<div class="msg-att-row">${msg.attachedFiles
              .map((f) => `<span class="msg-att-pill">${svgIcon('paperclip', 12)}<span>${escapeHtml(f)}</span></span>`)
              .join('')}</div>`
          : '';
        wrap.innerHTML = `<div class="msg-user-bubble">${attHtml}<div class="msg-user-text">${escapeHtml(msg.content)}</div></div>`;
        stream.appendChild(wrap);
      } else {
        const wrap = document.createElement('div');
        wrap.className = 'msg-row assistant';
        const metaBits: string[] = [];
        if (msg.latencyMs) metaBits.push(`用时 ${(msg.latencyMs / 1000).toFixed(1)}s`);
        if (msg.skillUsed) metaBits.push(`技能 /${msg.skillUsed}`);
        if (msg.toolCalls?.length) metaBits.push(`调用 ${msg.toolCalls.length} 项工具`);

        const toolsHtml = msg.toolCalls?.length
          ? `<div class="msg-tools-strip">${msg.toolCalls
              .map(
                (t) =>
                  `<span class="msg-tool-pill ${t.ok ? 'ok' : 'fail'}">${statusDot(t.ok ? 'ok' : 'err')}<span>${escapeHtml(t.toolName)} · ${escapeHtml(t.resultSummary)}</span></span>`
              )
              .join('')}</div>`
          : '';

        const reportHtml = msg.reportPath
          ? `<div class="msg-report-card">
              <div class="msg-report-info">${svgIcon('fileText', 14)}<span>REPORT · <strong>${escapeHtml(msg.reportFileName || '报告.md')}</strong></span></div>
              <div class="msg-report-btns">
                <button type="button" class="split-btn xs" data-open-md="${escapeHtml(msg.reportPath)}">
                  <span class="sb-part">VS CODE</span>
                  <span class="sb-part dot">打开</span>
                </button>
                <button type="button" class="st-btn ghost xs" data-open-dir="${escapeHtml(msg.reportPath)}">目录</button>
              </div>
            </div>`
          : '';

        wrap.innerHTML = `
          ${metaBits.length ? `<div class="msg-meta tabular-nums">${escapeHtml(metaBits.join(' · '))}</div>` : ''}
          ${toolsHtml}
          <div class="msg-md-body">${renderSafeMarkdown(msg.content)}</div>
          ${reportHtml}
        `;
        wrap.querySelector('[data-open-md]')?.addEventListener('click', (ev) => {
          const p = (ev.currentTarget as HTMLElement).dataset.openMd;
          if (p) void window.petAPI.openFileInVsCode(p);
        });
        wrap.querySelector('[data-open-dir]')?.addEventListener('click', (ev) => {
          const p = (ev.currentTarget as HTMLElement).dataset.openDir;
          if (p) void window.petAPI.openPathInExplorer(p);
        });
        stream.appendChild(wrap);
      }
    }

    if (this.isSending) {
      const pending = document.createElement('div');
      pending.className = 'msg-row assistant thinking';
      pending.innerHTML = `
        <div class="thinking-pill"><span class="dot-pulse"></span><span id="studio-live-status">${escapeHtml(this.liveStatusText || '正在思考...')}</span></div>
        <div class="msg-md-body" id="studio-stream-preview">${this.streamingText ? renderSafeMarkdown(this.streamingText) : ''}</div>
      `;
      stream.appendChild(pending);
    }

    if (scrollArea) {
      scrollArea.scrollTop = scrollArea.scrollHeight;
    }
  }

  private renderComposerChips(): void {
    const el = document.getElementById('studio-composer-chips');
    if (!el) return;
    const ws = this.config.agent?.activeWorkspaceDir || '';
    const hasItems =
      Boolean(ws) ||
      this.attachedFiles.length > 0 ||
      Boolean(this.attachedClipboardText) ||
      Boolean(this.pendingImageDataUrl);
    el.classList.toggle('hidden', !hasItems);
    el.innerHTML = '';
    if (!hasItems) return;

    if (ws) {
      const name = ws.split(/[\\/]/).pop() || ws;
      const chip = document.createElement('span');
      chip.className = 'st-chip blue';
      chip.innerHTML = `${svgIcon('folder', 12)}<span>${escapeHtml(name)}</span><button type="button" data-rm-ws title="解除绑定">${svgIcon('x', 11)}</button>`;
      chip.querySelector('[data-rm-ws]')?.addEventListener('click', async () => {
        await window.petAPI.updateConfig({
          agent: { ...this.config.agent, activeWorkspaceDir: '' }
        });
      });
      el.appendChild(chip);
    }

    for (const f of this.attachedFiles) {
      const chip = document.createElement('span');
      chip.className = 'st-chip';
      chip.innerHTML = `${svgIcon('paperclip', 12)}<span>${escapeHtml(f.name)}</span><button type="button" data-rm-f="${escapeHtml(f.id)}">${svgIcon('x', 11)}</button>`;
      chip.querySelector('[data-rm-f]')?.addEventListener('click', () => {
        this.attachedFiles = this.attachedFiles.filter((x) => x.id !== f.id);
        this.renderComposerChips();
      });
      el.appendChild(chip);
    }

    if (this.attachedClipboardText) {
      const chip = document.createElement('span');
      chip.className = 'st-chip';
      chip.innerHTML = `${svgIcon('clipboard', 12)}<span class="tabular-nums">剪贴板 · ${this.attachedClipboardText.length} 字</span><button type="button" data-rm-clip>${svgIcon('x', 11)}</button>`;
      chip.querySelector('[data-rm-clip]')?.addEventListener('click', () => {
        this.attachedClipboardText = null;
        this.renderComposerChips();
      });
      el.appendChild(chip);
    }

    if (this.pendingImageDataUrl) {
      const chip = document.createElement('span');
      chip.className = 'st-chip green';
      chip.innerHTML = `<img src="${this.pendingImageDataUrl}" class="chip-thumb" /><span>屏幕截图</span><button type="button" data-rm-img>${svgIcon('x', 11)}</button>`;
      chip.querySelector('[data-rm-img]')?.addEventListener('click', () => {
        this.pendingImageDataUrl = null;
        this.renderComposerChips();
      });
      el.appendChild(chip);
    }
  }

  private updateComposerModelLabel(): void {
    const btn = document.getElementById('comp-model-btn');
    if (btn) btn.innerHTML = `<span>${escapeHtml(this.getActiveModelShortName())}</span>${svgIcon('chevronDown', 13)}`;
  }

  private toggleComposerPopup(kind: 'none' | 'context' | 'model' | 'slash'): void {
    this.composerPopup = this.composerPopup === kind ? 'none' : kind;
    const box = document.getElementById('studio-composer-popup');
    if (!box) return;
    box.classList.toggle('hidden', this.composerPopup === 'none');
    if (this.composerPopup === 'none') return;

    if (this.composerPopup === 'context') {
      box.innerHTML = `
        <div class="pop-title">上下文</div>
        <button type="button" class="pop-row" data-ctx="files"><span class="pop-row-lead">${svgIcon('paperclip', 14)}<span>添加文件</span></span><small>代码 / Markdown / 图片</small></button>
        <button type="button" class="pop-row" data-ctx="ws"><span class="pop-row-lead">${svgIcon('folder', 14)}<span>选择工作区目录</span></span><small>代码上下文与报告输出</small></button>
        <button type="button" class="pop-row" data-ctx="clip"><span class="pop-row-lead">${svgIcon('clipboard', 14)}<span>附加剪贴板</span></span><small>报错文本或段落</small></button>
        <div class="pop-title">视觉与浏览器</div>
        <button type="button" class="pop-row" data-ctx="screen"><span class="pop-row-lead">${svgIcon('camera', 14)}<span>全屏截屏识错</span></span><small class="tabular-nums">Alt+Shift+P</small></button>
        <button type="button" class="pop-row" data-ctx="snip"><span class="pop-row-lead">${svgIcon('crop', 14)}<span>框选区域截图</span></span><small class="tabular-nums">Alt+Shift+X</small></button>
        <button type="button" class="pop-row" data-ctx="browser"><span class="pop-row-lead">${svgIcon('globe', 14)}<span>隔离浏览器检查</span></span><small>Edge / Chrome</small></button>
      `;
      box.querySelectorAll('[data-ctx]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const act = (btn as HTMLElement).dataset.ctx;
          this.toggleComposerPopup('none');
          if (act === 'files') {
            const picked = await window.petAPI.pickContextFiles();
            for (const f of picked) {
              if (!this.attachedFiles.some((x) => x.path === f.path)) this.attachedFiles.push(f);
            }
            this.attachedFiles = this.attachedFiles.slice(0, 4);
            this.renderComposerChips();
          } else if (act === 'ws') {
            await window.petAPI.pickWorkspaceDir();
          } else if (act === 'clip') {
            const clip = await window.petAPI.readClipboardPreview();
            if (!clip) this.toast('当前剪贴板为空');
            else {
              this.attachedClipboardText = clip;
              this.renderComposerChips();
            }
          } else if (act === 'screen') {
            await this.runStudioScreenCapture('fullscreen');
          } else if (act === 'snip') {
            await this.runStudioScreenCapture('region');
          } else if (act === 'browser') {
            const inp = document.getElementById('studio-composer-input') as HTMLTextAreaElement;
            inp.value = '帮我在隔离浏览器中打开并检查前端报错：http://localhost:';
            inp.focus();
          }
        });
      });
      return;
    }

    if (this.composerPopup === 'model') {
      const profiles = this.config.aiProfiles ?? [];
      const locals = this.config.localModels ?? [];
      box.innerHTML = '<div class="pop-title">云端模型预设</div>';
      if (profiles.length === 0) {
        box.innerHTML += '<div class="pop-empty">暂无云端预设（可在左侧「模型与语音」添加）</div>';
      } else {
        for (const p of profiles) {
          const active =
            this.config.activeAiProfileId === p.id ||
            (this.config.ai.baseUrl === p.baseUrl && this.config.ai.model === p.model);
          const row = document.createElement('button');
          row.type = 'button';
          row.className = `pop-row ${active ? 'active' : ''}`;
          row.innerHTML = `<span class="pop-row-lead">${svgIcon('cloud', 14)}<span><strong>${escapeHtml(p.name)}</strong> <small>${escapeHtml(p.model)}</small></span></span><small>${active ? '当前' : '切换'}</small>`;
          row.addEventListener('click', async () => {
            this.toggleComposerPopup('none');
            await this.activateCloudProfile(p);
            this.updateComposerModelLabel();
          });
          box.appendChild(row);
        }
      }
      const h2 = document.createElement('div');
      h2.className = 'pop-title';
      h2.textContent = '本地模型 (GGUF / Ollama)';
      box.appendChild(h2);
      if (locals.length === 0) {
        const em = document.createElement('div');
        em.className = 'pop-empty';
        em.textContent = '暂无本地模型';
        box.appendChild(em);
      } else {
        for (const m of locals) {
          const active =
            this.config.activeLocalModelId === m.id ||
            (this.config.ai.baseUrl === m.baseUrl && this.config.ai.model === m.model);
          const row = document.createElement('button');
          row.type = 'button';
          row.className = `pop-row ${active ? 'active' : ''}`;
          row.innerHTML = `<span class="pop-row-lead">${svgIcon('monitor', 14)}<span><strong>${escapeHtml(m.name)}</strong> <small>${escapeHtml(m.runtime)}</small></span></span><small>${active ? '当前' : '切换'}</small>`;
          row.addEventListener('click', async () => {
            this.toggleComposerPopup('none');
            await this.activateLocalModel(m);
            this.updateComposerModelLabel();
          });
          box.appendChild(row);
        }
      }
      return;
    }

    if (this.composerPopup === 'slash') {
      const inp = document.getElementById('studio-composer-input') as HTMLTextAreaElement | null;
      const options = inp?.value.trimStart().startsWith('/')
        ? filterSlashOptions(inp.value, this.skills)
        : getAllSlashOptions(this.skills);
      this.renderSlashPopupItems(box, options);
    }
  }

  private renderSlashPopupItems(
    box: HTMLElement,
    options: ReturnType<typeof getAllSlashOptions>
  ): void {
    box.innerHTML = '<div class="pop-title">斜杠指令与外部技能</div>';
    if (options.length === 0) {
      box.innerHTML += '<div class="pop-empty">没有匹配的指令或技能</div>';
      return;
    }
    for (const opt of options.slice(0, 18)) {
      const row = document.createElement('button');
      row.type = 'button';
      row.className = 'pop-row';
      row.innerHTML = `
        <span class="pop-slash-main">
          <code>${escapeHtml(opt.label)}</code>
          <small>${escapeHtml(opt.description)}</small>
        </span>
        <span class="st-badge ${opt.kind === 'skill' ? 'blue' : ''}">${escapeHtml(opt.badge)}</span>
      `;
      row.addEventListener('click', () => {
        const inp = document.getElementById('studio-composer-input') as HTMLTextAreaElement | null;
        this.toggleComposerPopup('none');
        if (!inp) return;
        if (['new', 'clear', 'compact', 'workspace', 'screen', 'snip', 'skills', 'help'].includes(opt.command)) {
          inp.value = `/${opt.command}`;
          void this.handleStudioSend();
        } else {
          inp.value = `/${opt.command} `;
          inp.focus();
        }
      });
      box.appendChild(row);
    }
  }

  private bindChatEvents(): void {
    const input = document.getElementById('studio-composer-input') as HTMLTextAreaElement;
    document.getElementById('comp-plus-btn')?.addEventListener('click', () => {
      this.toggleComposerPopup('context');
    });
    document.getElementById('comp-skill-btn')?.addEventListener('click', () => {
      this.toggleComposerPopup('slash');
    });
    document.getElementById('comp-model-btn')?.addEventListener('click', () => {
      this.toggleComposerPopup('model');
    });
    document.getElementById('comp-send-btn')?.addEventListener('click', () => {
      void this.handleStudioSend();
    });
    document.getElementById('comp-mic-btn')?.addEventListener('click', () => {
      void this.toggleStudioVoice();
    });

    input.addEventListener('input', () => {
      if (input.value.trimStart().startsWith('/') && !input.value.includes(' ')) {
        this.composerPopup = 'slash';
        const box = document.getElementById('studio-composer-popup');
        if (box) {
          box.classList.remove('hidden');
          this.renderSlashPopupItems(box, filterSlashOptions(input.value, this.skills));
        }
      } else if (this.composerPopup === 'slash') {
        this.toggleComposerPopup('none');
      }
    });

    input.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter' && !ev.shiftKey && !ev.isComposing) {
        ev.preventDefault();
        void this.handleStudioSend();
      } else if (ev.key === 'Escape' && this.composerPopup !== 'none') {
        this.toggleComposerPopup('none');
      }
    });
  }

  private async runStudioScreenCapture(mode: 'fullscreen' | 'region'): Promise<void> {
    try {
      const shot =
        mode === 'region'
          ? await window.petAPI.startRegionSnip()
          : await window.petAPI.captureFullScreen();
      if (!shot) return;
      this.pendingImageDataUrl = shot.dataUrl;
      this.renderComposerChips();
      const inp = document.getElementById('studio-composer-input') as HTMLTextAreaElement | null;
      if (inp && !inp.value.trim()) {
        inp.value = '帮我识别图中的报错或问题，给出原因和修复步骤';
      }
      inp?.focus();
      this.toast('截图已附入输入框，可直接补充提问后按回车发送');
    } catch (err) {
      this.toast(`截屏失败：${err instanceof Error ? err.message : String(err)}`);
    }
  }

  private async toggleStudioVoice(): Promise<void> {
    const btn = document.getElementById('comp-mic-btn');
    if (!this.recorder.isRecording()) {
      try {
        await this.recorder.start();
        btn?.classList.add('recording');
        if (btn) btn.innerHTML = svgIcon('square', 13);
        this.toast('正在录音，再次点击结束识别');
      } catch (err) {
        this.toast(`麦克风启动失败：${err instanceof Error ? err.message : String(err)}`);
      }
      return;
    }

    btn?.classList.remove('recording');
    if (btn) btn.innerHTML = svgIcon('mic', 15);
    this.toast('正在离线转文字...');
    try {
      const { buffer, mimeType } = await this.recorder.stop();
      const text = await window.petAPI.transcribeAudio(buffer, mimeType);
      if (!text) {
        this.toast('未识别到清晰语音，请重试');
        return;
      }
      const inp = document.getElementById('studio-composer-input') as HTMLTextAreaElement | null;
      if (inp) {
        inp.value = inp.value ? `${inp.value} ${text}` : text;
        inp.focus();
      }
      this.toast('语音已转写填入输入框');
    } catch (err) {
      this.toast(`语音识别失败：${err instanceof Error ? err.message : String(err)}`);
    }
  }

  private async handleStudioSend(): Promise<void> {
    if (this.isSending) return;
    const inp = document.getElementById('studio-composer-input') as HTMLTextAreaElement | null;
    if (!inp) return;
    const raw = inp.value.trim();

    if (!raw && this.attachedFiles.length === 0 && !this.attachedClipboardText && !this.pendingImageDataUrl) {
      return;
    }

    this.toggleComposerPopup('none');

    // Handle local built-in default Agent slash commands immediately
    const cmdMatch = raw.match(/^\/([a-zA-Z0-9_-]+)$/);
    if (cmdMatch) {
      const cmd = cmdMatch[1].toLowerCase();
      if (cmd === 'new') {
        inp.value = '';
        this.createFreshSession(true);
        this.toast('已新建对话');
        return;
      }
      if (cmd === 'clear') {
        inp.value = '';
        const s = this.getActiveSession();
        s.messages = [];
        s.updatedAt = Date.now();
        this.conversations = await window.petAPI.saveConversation(s);
        this.renderChatStream(s);
        this.toast('已清空当前对话');
        return;
      }
      if (cmd === 'workspace') {
        inp.value = '';
        await window.petAPI.pickWorkspaceDir();
        return;
      }
      if (cmd === 'screen') {
        inp.value = '';
        await this.runStudioScreenCapture('fullscreen');
        return;
      }
      if (cmd === 'snip') {
        inp.value = '';
        await this.runStudioScreenCapture('region');
        return;
      }
      if (cmd === 'skills' || cmd === 'help') {
        inp.value = '';
        const session = this.getActiveSession();
        const enabled = this.skills.filter((s) => s.enabled);
        const listMd =
          cmd === 'skills'
            ? `### 已加载外部技能（${enabled.length} 个）\n\n${
                enabled.length > 0
                  ? enabled.map((s) => `- \`/${s.name}\`：${s.description}`).join('\n')
                  : '当前暂无已启用的技能，请到左侧 **「技能库」** 添加自定义技能文件夹。'
              }`
            : `### DragonPet 默认斜杠指令与技能\n\n- \`/plan <任务>\`：分步规划模式\n- \`/new\` / \`/clear\`：新建或清空会话\n- \`/compact\`：压缩总结当前长对话上下文\n- \`/workspace\`：切换当前工作区文件夹\n- \`/screen\` / \`/snip\`：全屏或框选截屏识错\n- \`/skills\`：查看已扫描的外部技能（当前已启用 **${enabled.length}** 个，直接输入 \`/技能名\` 即可调用）`;
        session.messages.push({
          id: `sys-${Date.now()}`,
          role: 'assistant',
          content: listMd,
          timestamp: Date.now()
        });
        this.renderChatStream(session);
        return;
      }
      if (cmd === 'compact') {
        inp.value = '';
        const session = this.getActiveSession();
        const history: ChatMessage[] = session.messages.map((m) => ({
          role: m.role,
          content: m.content,
          timestamp: m.timestamp
        }));
        this.isSending = true;
        this.liveStatusText = '正在压缩总结上下文...';
        this.renderChatStream(session);
        try {
          const summary = await window.petAPI.compactHistory(history);
          session.messages = [
            {
              id: `cmp-${Date.now()}`,
              role: 'assistant',
              content: `**已压缩上下文摘要（/compact）**\n\n${summary}`,
              timestamp: Date.now()
            }
          ];
          session.updatedAt = Date.now();
          this.conversations = await window.petAPI.saveConversation(session);
          this.toast('上下文已压缩');
        } catch (err) {
          this.toast(err instanceof Error ? err.message : String(err));
        } finally {
          this.isSending = false;
          this.renderChatStream(session);
          this.renderSidebar();
        }
        return;
      }
    }

    const session = this.getActiveSession();
    const userDisplay =
      raw ||
      (this.pendingImageDataUrl
        ? '帮我识别图中的报错或问题，给出原因和修复步骤'
        : this.attachedFiles.length > 0
          ? '请分析我附加的文件内容'
          : '请解读我附加的剪贴板内容');

    const attachedNames = this.attachedFiles.map((f) => f.name);
    const attachedPaths = this.attachedFiles.map((f) => f.path);
    const clipPayload = this.attachedClipboardText;
    const imgPayload = this.pendingImageDataUrl;

    const historyBefore: ChatMessage[] = session.messages.map((m) => ({
      role: m.role,
      content: m.content,
      timestamp: m.timestamp
    }));

    const userMsg: ConversationMessage = {
      id: `u-${Date.now().toString(36)}`,
      role: 'user',
      content: userDisplay,
      timestamp: Date.now(),
      attachedFiles: attachedNames.length ? attachedNames : undefined
    };
    session.messages.push(userMsg);
    if (session.title === '新对话') {
      session.title = userDisplay.replace(/^\/[a-zA-Z0-9_-]+\s*/, '').slice(0, 26) || userDisplay.slice(0, 26);
    }
    session.updatedAt = Date.now();

    inp.value = '';
    this.attachedFiles = [];
    this.attachedClipboardText = null;
    this.pendingImageDataUrl = null;
    this.isSending = true;
    this.streamingText = '';
    this.liveStatusText = imgPayload ? '正在发送截图进行视觉分析...' : 'OpenCode 2.6.6 正在思考与调度工具...';

    this.renderComposerChips();
    this.renderSidebar();
    this.renderHeaderMeta();
    this.renderChatStream(session);

    try {
      const effectivePrompt = clipPayload
        ? `${userDisplay}\n\n【用户附加的剪贴板内容】\n${clipPayload}`
        : userDisplay;

      const reply = imgPayload
        ? await window.petAPI.chatWithImage(historyBefore, effectivePrompt, imgPayload, session.id)
        : await window.petAPI.chat(
            historyBefore,
            effectivePrompt,
            attachedPaths.length ? attachedPaths : undefined,
            session.id
          );

      session.messages.push({
        id: `a-${Date.now().toString(36)}`,
        role: 'assistant',
        content: reply.text,
        timestamp: Date.now(),
        mood: reply.mood,
        toolCalls: reply.toolCalls,
        toolModeUsed: reply.toolModeUsed,
        latencyMs: reply.latencyMs,
        reportPath: reply.reportPath,
        reportFileName: reply.reportFileName,
        skillUsed: reply.skillUsed
      });
      session.updatedAt = Date.now();
      this.conversations = await window.petAPI.saveConversation(session);
    } catch (err) {
      session.messages.push({
        id: `e-${Date.now().toString(36)}`,
        role: 'assistant',
        content: `请求失败：${err instanceof Error ? err.message : String(err)}`,
        timestamp: Date.now()
      });
    } finally {
      this.isSending = false;
      this.liveStatusText = '';
      this.renderChatStream(session);
      this.renderSidebar();
      this.renderInspector();
    }
  }

  /* ===================== TAB 2: SKILLS LIBRARY ===================== */

  private renderSkillsView(container: HTMLElement): void {
    const dirs = this.config.agent.skillsDirs ?? [];
    container.innerHTML = `
      <div class="settings-panel">
        <div class="panel-head">
          <div>
            <h2>技能库</h2>
            <p>添加本机任意位置的技能目录（支持 <code>SKILL.md</code> 与独立 <code>.md</code>），在对话中输入 <code>/技能名</code> 即可调用。</p>
          </div>
          <div class="btn-group">
            <button class="st-btn primary sm" id="btn-pick-skills-dir" type="button">${svgIcon('folder', 14)}<span>添加目录</span></button>
            <button class="st-btn ghost sm" id="btn-reload-skills" type="button">${svgIcon('refresh', 14)}<span>重新扫描</span></button>
          </div>
        </div>

        <div class="st-card">
          <h3>扫描目录</h3>
          <div class="st-list" id="skills-dirs-list">
            ${
              dirs.length > 0
                ? dirs
                    .map(
                      (d) => `
                  <div class="st-row">
                    <code>${escapeHtml(d)}</code>
                    <div class="btn-group">
                      <button class="st-btn ghost xs" data-open-sdir="${escapeHtml(d)}">打开</button>
                      <button class="st-btn ghost xs danger" data-del-sdir="${escapeHtml(d)}">移除</button>
                    </div>
                  </div>`
                    )
                    .join('')
                : '<div class="st-empty">尚未添加技能目录，点击右上角「添加目录」指向本机路径。</div>'
            }
          </div>
        </div>

        <div class="st-card">
          <div class="card-head-row">
            <h3>已发现技能 <span class="count-inline tabular-nums">${this.skills.length}</span></h3>
            <span class="st-meta">对话中键入 <code>/技能名</code> 即可激活</span>
          </div>
          <div class="skills-grid" id="skills-cards">
            ${
              this.skills.length > 0
                ? this.skills
                    .map(
                      (s) => `
                  <div class="skill-card ${s.enabled ? '' : 'disabled'}">
                    <div class="skill-card-head">
                      <label class="skill-toggle">
                        <input type="checkbox" ${s.enabled ? 'checked' : ''} data-toggle-skill="${escapeHtml(s.id)}" />
                        <strong>/${escapeHtml(s.name)}</strong>
                      </label>
                      <div class="btn-group">
                        <button class="st-btn primary xs" data-use-skill="${escapeHtml(s.name)}">调用</button>
                        <button class="st-btn ghost xs" data-edit-skill="${escapeHtml(s.filePath)}">源码</button>
                      </div>
                    </div>
                    <p class="skill-desc">${escapeHtml(s.description)}</p>
                    <div class="skill-path" title="${escapeHtml(s.filePath)}">${escapeHtml(s.filePath)}</div>
                  </div>`
                    )
                    .join('')
                : '<div class="st-empty">未在已选目录中发现 SKILL.md 文件。</div>'
            }
          </div>
        </div>
      </div>
    `;

    container.querySelector('#btn-pick-skills-dir')?.addEventListener('click', async () => {
      const chosen = await window.petAPI.pickSkillsDir();
      if (chosen) {
        this.skills = await window.petAPI.listSkills();
        this.toast(`已添加技能目录，共加载 ${this.skills.length} 个技能`);
        this.renderSidebar();
        this.renderMainContent();
      }
    });

    container.querySelector('#btn-reload-skills')?.addEventListener('click', async () => {
      this.skills = await window.petAPI.reloadSkills();
      this.toast(`重新扫描完成，共加载 ${this.skills.length} 个技能`);
      this.renderSidebar();
      this.renderMainContent();
    });

    container.querySelectorAll('[data-open-sdir]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const d = (btn as HTMLElement).dataset.openSdir;
        if (d) void window.petAPI.openPathInExplorer(d);
      });
    });

    container.querySelectorAll('[data-del-sdir]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const d = (btn as HTMLElement).dataset.delSdir;
        const next = (this.config.agent.skillsDirs ?? []).filter((x) => x !== d);
        this.config = await window.petAPI.updateConfig({
          agent: { ...this.config.agent, skillsDirs: next }
        });
        this.skills = await window.petAPI.listSkills();
        this.renderSidebar();
        this.renderMainContent();
        this.toast('已移除 Skills 目录');
      });
    });

    container.querySelectorAll('[data-toggle-skill]').forEach((cb) => {
      cb.addEventListener('change', async (ev) => {
        const id = (cb as HTMLElement).dataset.toggleSkill!;
        const checked = (ev.target as HTMLInputElement).checked;
        this.skills = await window.petAPI.toggleSkillEnabled(id, checked);
        this.renderSidebar();
        this.renderInspector();
      });
    });

    container.querySelectorAll('[data-use-skill]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const name = (btn as HTMLElement).dataset.useSkill!;
        this.activeTab = 'chat';
        this.renderSidebar();
        this.renderMainContent();
        const inp = document.getElementById('studio-composer-input') as HTMLTextAreaElement | null;
        if (inp) {
          inp.value = `/${name} `;
          inp.focus();
        }
      });
    });

    container.querySelectorAll('[data-edit-skill]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const fp = (btn as HTMLElement).dataset.editSkill;
        if (fp) void window.petAPI.openFileInVsCode(fp);
      });
    });
  }

  /* ===================== TAB 3: MODELS & OFFLINE VOICE ===================== */

  private renderModelsView(container: HTMLElement): void {
    container.innerHTML = `
      <div class="settings-panel">
        <div class="panel-head">
          <div>
            <h2>模型与语音</h2>
            <p>管理云端 API 预设、本地 GGUF 推理服务与离线语音转写。</p>
          </div>
        </div>

        <div class="st-card">
          <h3>云端 API 预设</h3>
          <div class="st-list" id="ai-profile-list"></div>
          <div class="st-grid">
            <div class="st-field full">
              <label>预设名称（可选）</label>
              <input id="ai-profile-name" type="text" placeholder="留空默认使用模型 ID" />
            </div>
            <div class="st-field full">
              <label>API Base URL</label>
              <input id="ai-base-url" type="text" value="${escapeHtml(this.config.ai.baseUrl)}" placeholder="https://api.deepseek.com/v1" />
            </div>
            <div class="st-field full">
              <label>API Key（本地接口可留空）</label>
              <input id="ai-api-key" type="password" value="${escapeHtml(this.config.ai.apiKey)}" placeholder="sk-..." />
            </div>
            <div class="st-field">
              <label>模型名称</label>
              <input id="ai-model" type="text" value="${escapeHtml(this.config.ai.model)}" />
            </div>
            <div class="st-field">
              <label>Temperature</label>
              <input id="ai-temp" type="number" min="0" max="1.5" step="0.1" value="${this.config.ai.temperature}" />
            </div>
            <div class="st-field">
              <label>最大输出 Token</label>
              <input id="ai-max-tokens" type="number" min="50" max="2000" value="${this.config.ai.maxTokens}" />
            </div>
            <div class="st-field">
              <label>上下文轮数</label>
              <input id="ai-history-turns" type="number" min="1" max="30" value="${this.config.ai.historyTurns}" />
            </div>
          </div>
          <label class="st-check"><input id="ai-guardrails" type="checkbox" ${this.config.ai.weakModelGuardrails ? 'checked' : ''} /> 轻量模型兜底约束（气泡短句与情绪标签容错）</label>
          <div class="btn-group">
            <button class="st-btn ghost sm" id="btn-test-ai" type="button">测试连接</button>
            <button class="st-btn primary sm" id="btn-save-ai-profile" type="button">保存为预设</button>
            <button class="st-btn ghost sm hidden" id="btn-cancel-edit-profile" type="button">取消编辑</button>
            <button class="st-btn ghost sm" id="btn-save-ai-only" type="button">仅应用参数</button>
            <span class="st-meta tabular-nums" id="ai-test-result"></span>
          </div>
          <div class="discovered-box hidden" id="ai-discovered-models"></div>
        </div>

        <div class="st-card">
          <div class="card-head-row">
            <h3>本地推理模型</h3>
            <div class="btn-group">
              <button class="st-btn ghost xs" id="btn-scan-local-dir" type="button">${svgIcon('search', 13)}<span>扫描目录</span></button>
              <button class="st-btn ghost xs" id="btn-probe-local-ports" type="button">${svgIcon('activity', 13)}<span>探测端口</span></button>
              <button class="st-btn ghost xs" id="btn-toggle-add-local" type="button">${svgIcon('plus', 13)}<span>手动添加</span></button>
              <button class="st-btn ghost xs danger hidden" id="btn-stop-local" type="button">${svgIcon('square', 12)}<span>停止服务</span></button>
            </div>
          </div>
          <div class="st-status-bar" id="local-server-status"></div>
          <div class="st-subform hidden" id="local-add-form">
            <div class="st-grid">
              <div class="st-field"><label>显示名称</label><input id="lm-name" type="text" placeholder="Qwen3.5-4B" /></div>
              <div class="st-field">
                <label>推理引擎</label>
                <select id="lm-runtime">${Object.entries(RUNTIME_DEFAULTS)
                  .map(([k, v]) => `<option value="${k}">${escapeHtml(v.label)}</option>`)
                  .join('')}</select>
              </div>
              <div class="st-field"><label>Base URL</label><input id="lm-url" type="text" value="${RUNTIME_DEFAULTS.koboldcpp.url}" /></div>
              <div class="st-field"><label>模型 ID</label><input id="lm-model" type="text" value="${RUNTIME_DEFAULTS.koboldcpp.model}" /></div>
              <div class="st-field full"><label>GGUF 文件（可选）</label><div class="input-row"><input id="lm-gguf" type="text" /><button class="st-btn ghost sm" type="button" id="btn-pick-gguf">浏览</button></div></div>
              <div class="st-field full"><label>启动器路径（可选）</label><div class="input-row"><input id="lm-exe" type="text" /><button class="st-btn ghost sm" type="button" id="btn-pick-exe">浏览</button></div></div>
              <div class="st-field full"><label>启动参数（可选）</label><input id="lm-args" type="text" /></div>
            </div>
            <div class="btn-group">
              <button class="st-btn primary sm" id="btn-confirm-add-local" type="button">添加模型</button>
              <button class="st-btn ghost sm" id="btn-cancel-add-local" type="button">取消</button>
            </div>
          </div>
          <div class="st-list" id="local-model-list"></div>
        </div>

        <div class="st-card">
          <h3>离线语音识别 (ASR)</h3>
          <div class="st-status-bar" id="local-asr-status"></div>
          <div class="st-grid">
            <div class="st-field full">
              <label>识别引擎</label>
              <select id="asr-provider">
                <option value="local-offline" ${this.config.asr.provider !== 'whisper-api' ? 'selected' : ''}>内置离线引擎 · SenseVoiceSmall (int8 CPU)</option>
                <option value="whisper-api" ${this.config.asr.provider === 'whisper-api' ? 'selected' : ''}>外部 OpenAI Whisper API</option>
              </select>
            </div>
          </div>
          <div class="st-grid ${this.config.asr.provider !== 'whisper-api' ? 'hidden' : ''}" id="asr-api-fields">
            <div class="st-field full"><label>ASR Base URL</label><input id="asr-base-url" type="text" value="${escapeHtml(this.config.asr.baseUrl)}" /></div>
            <div class="st-field full"><label>ASR API Key</label><input id="asr-api-key" type="password" value="${escapeHtml(this.config.asr.apiKey)}" /></div>
            <div class="st-field"><label>ASR 模型</label><input id="asr-model" type="text" value="${escapeHtml(this.config.asr.model)}" /></div>
            <div class="st-field"><label>语言</label><input id="asr-lang" type="text" value="${escapeHtml(this.config.asr.language)}" /></div>
          </div>
          <label class="st-check"><input id="asr-enabled" type="checkbox" ${this.config.asr.enabled ? 'checked' : ''} /> 启用麦克风语音输入（快捷键 Alt+Shift+V）</label>
          <div class="btn-group">
            <button class="st-btn primary sm" id="btn-save-asr" type="button">保存语音设置</button>
          </div>
        </div>
      </div>
    `;

    this.renderAiProfiles();
    this.renderLocalStatusBar();
    this.renderLocalModels();
    this.renderLocalAsrStatus();
    this.bindModelsViewEvents();
  }

  private renderAiProfiles(): void {
    const el = document.getElementById('ai-profile-list');
    if (!el) return;
    const list = this.config.aiProfiles ?? [];
    el.innerHTML = '';
    if (list.length === 0) {
      el.innerHTML = '<div class="st-empty">尚未保存云端预设。填好接口信息后点「测试连接」可一键批量导入模型。</div>';
      return;
    }
    for (const p of list) {
      const isActive =
        this.config.activeAiProfileId === p.id ||
        (!this.config.activeLocalModelId &&
          this.config.ai.baseUrl === p.baseUrl &&
          this.config.ai.model === p.model);
      const row = document.createElement('div');
      row.className = `st-row ${isActive ? 'active' : ''}`;
      row.innerHTML = `
        <div class="st-row-main">
          <div class="row-title-line">${svgIcon('cloud', 14)}<strong>${escapeHtml(p.name)}</strong></div>
          <small>${escapeHtml(p.model)} · ${escapeHtml(p.baseUrl)}</small>
        </div>
        <div class="btn-group">
          <button class="st-btn ${isActive ? 'ghost' : 'primary'} xs" data-p-use>${isActive ? '使用中' : '切换'}</button>
          <button class="st-btn ghost xs" data-p-edit>编辑</button>
          <button class="st-btn ghost xs danger" data-p-del>删除</button>
        </div>
      `;
      row.querySelector('[data-p-use]')?.addEventListener('click', () => void this.activateCloudProfile(p));
      row.querySelector('[data-p-edit]')?.addEventListener('click', () => {
        this.editingAiProfileId = p.id;
        (document.getElementById('ai-profile-name') as HTMLInputElement).value = p.name;
        (document.getElementById('ai-base-url') as HTMLInputElement).value = p.baseUrl;
        (document.getElementById('ai-api-key') as HTMLInputElement).value = p.apiKey;
        (document.getElementById('ai-model') as HTMLInputElement).value = p.model;
        const saveBtn = document.getElementById('btn-save-ai-profile');
        if (saveBtn) saveBtn.textContent = '保存修改';
        document.getElementById('btn-cancel-edit-profile')?.classList.remove('hidden');
      });
      row.querySelector('[data-p-del]')?.addEventListener('click', async () => {
        const next = (this.config.aiProfiles ?? []).filter((x) => x.id !== p.id);
        this.config = await window.petAPI.updateConfig({
          aiProfiles: next,
          activeAiProfileId: this.config.activeAiProfileId === p.id ? '' : this.config.activeAiProfileId
        });
        this.renderAiProfiles();
        this.toast(`已删除预设：${p.name}`);
      });
      el.appendChild(row);
    }
  }

  private renderLocalStatusBar(): void {
    const bar = document.getElementById('local-server-status');
    const stopBtn = document.getElementById('btn-stop-local');
    if (bar) {
      bar.className = `st-status-bar ${this.serverStatus.running ? 'ok' : this.serverStatus.starting ? 'warn' : ''}`;
      bar.textContent = `${this.serverStatus.message ?? '未启动本地推理进程'}${
        this.serverStatus.baseUrl ? ` · ${this.serverStatus.baseUrl}` : ''
      }`;
    }
    stopBtn?.classList.toggle('hidden', !this.serverStatus.running && !this.serverStatus.starting);
  }

  private renderLocalAsrStatus(): void {
    const bar = document.getElementById('local-asr-status');
    if (!bar) return;
    if (!this.localAsrStatus) {
      bar.textContent = '检测中...';
      return;
    }
    bar.className = `st-status-bar ${this.localAsrStatus.ready ? 'ok' : 'warn'}`;
    bar.textContent = `${this.localAsrStatus.engine} · ${this.localAsrStatus.message}`;
  }

  private renderLocalModels(): void {
    const el = document.getElementById('local-model-list');
    if (!el) return;
    const list = this.config.localModels ?? [];
    el.innerHTML = '';
    if (list.length === 0) {
      el.innerHTML = '<div class="st-empty">尚未添加本地模型，点击上方「扫描文件夹」或「探测端口」即可导入。</div>';
      return;
    }
    for (const entry of list) {
      const isSelected =
        this.config.activeLocalModelId === entry.id ||
        (this.config.ai.baseUrl === entry.baseUrl && this.config.ai.model === entry.model);
      const isRunning = this.serverStatus.running && this.serverStatus.entryId === entry.id;
      const row = document.createElement('div');
      row.className = `st-row ${isSelected ? 'active' : ''}`;
      row.innerHTML = `
        <div class="st-row-main">
          <div class="row-title-line">${svgIcon('monitor', 14)}<strong>${escapeHtml(entry.name)}</strong><span class="st-badge">${escapeHtml(entry.runtime)}</span></div>
          <small>${escapeHtml(entry.baseUrl)} · ${escapeHtml(entry.model)}</small>
        </div>
        <div class="btn-group">
          ${entry.executablePath ? `<button class="st-btn ghost xs" data-lm-run>${isRunning ? '运行中' : '启动'}</button>` : ''}
          <button class="st-btn ${isSelected ? 'ghost' : 'primary'} xs" data-lm-use>${isSelected ? '使用中' : '切换'}</button>
          <button class="st-btn ghost xs danger" data-lm-del>删除</button>
        </div>
      `;
      row.querySelector('[data-lm-use]')?.addEventListener('click', () => void this.activateLocalModel(entry));
      row.querySelector('[data-lm-run]')?.addEventListener('click', async () => {
        try {
          await this.activateLocalModel(entry);
          this.toast('正在启动本地模型服务...');
          await window.petAPI.startLocalModel(entry);
          this.toast(`本地模型 ${entry.name} 已就绪`);
        } catch (err) {
          this.toast(err instanceof Error ? err.message : String(err));
        }
      });
      row.querySelector('[data-lm-del]')?.addEventListener('click', async () => {
        const next = (this.config.localModels ?? []).filter((x) => x.id !== entry.id);
        this.config = await window.petAPI.updateConfig({ localModels: next });
        this.renderLocalModels();
      });
      el.appendChild(row);
    }
  }

  private bindModelsViewEvents(): void {
    document.getElementById('btn-test-ai')?.addEventListener('click', async () => {
      const baseUrl = (document.getElementById('ai-base-url') as HTMLInputElement).value.trim();
      const apiKey = (document.getElementById('ai-api-key') as HTMLInputElement).value.trim();
      const out = document.getElementById('ai-test-result');
      if (out) out.textContent = '连接测试中...';
      const res = await window.petAPI.testAiConnection(baseUrl, apiKey);
      if (out) {
        out.textContent = res.ok
          ? `连接正常 · ${res.latencyMs} ms · ${res.models.length} 个可用模型`
          : `连接失败：${res.error}`;
      }
      const box = document.getElementById('ai-discovered-models');
      if (!box) return;
      if (!res.ok || res.models.length === 0) {
        box.classList.add('hidden');
        return;
      }
      this.lastDiscoveredModels = res.models;
      box.classList.remove('hidden');
      box.innerHTML = `
        <div class="card-head-row">
          <span class="st-meta">点击标签填入，或批量导入预设</span>
          <button class="st-btn primary xs" id="btn-import-all-models" type="button">批量导入 (${Math.min(12, res.models.length)})</button>
        </div>
        <div class="chip-wrap">${res.models
          .slice(0, 16)
          .map((m) => `<button type="button" class="st-chip clickable" data-pick-m="${escapeHtml(m)}">${escapeHtml(m)}</button>`)
          .join('')}</div>
      `;
      box.querySelectorAll('[data-pick-m]').forEach((c) => {
        c.addEventListener('click', () => {
          const m = (c as HTMLElement).dataset.pickM!;
          (document.getElementById('ai-model') as HTMLInputElement).value = m;
          (document.getElementById('ai-profile-name') as HTMLInputElement).value = m;
        });
      });
      box.querySelector('#btn-import-all-models')?.addEventListener('click', async () => {
        const existing = [...(this.config.aiProfiles ?? [])];
        let firstId = '';
        for (const m of this.lastDiscoveredModels.slice(0, 12)) {
          const hit = existing.find((p) => p.baseUrl === baseUrl && p.model === m);
          if (hit) {
            hit.apiKey = apiKey;
            if (!firstId) firstId = hit.id;
          } else {
            const np: AIModelProfile = {
              id: `prof-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
              name: m,
              baseUrl,
              apiKey,
              model: m,
              temperature: Number((document.getElementById('ai-temp') as HTMLInputElement).value) || 0.7,
              maxTokens: Number((document.getElementById('ai-max-tokens') as HTMLInputElement).value) || 320,
              weakModelGuardrails: (document.getElementById('ai-guardrails') as HTMLInputElement).checked
            };
            existing.push(np);
            if (!firstId) firstId = np.id;
          }
        }
        this.config = await window.petAPI.updateConfig({
          aiProfiles: existing,
          activeAiProfileId: firstId,
          activeLocalModelId: '',
          ai: { ...this.config.ai, baseUrl, apiKey, model: this.lastDiscoveredModels[0] }
        });
        this.renderAiProfiles();
        this.toast('已批量导入云端模型预设');
      });
    });

    document.getElementById('btn-cancel-edit-profile')?.addEventListener('click', () => {
      this.editingAiProfileId = null;
      (document.getElementById('ai-profile-name') as HTMLInputElement).value = '';
      const saveBtn = document.getElementById('btn-save-ai-profile');
      if (saveBtn) saveBtn.textContent = '保存为预设';
      document.getElementById('btn-cancel-edit-profile')?.classList.add('hidden');
    });

    const readAiForm = () => ({
      customName: (document.getElementById('ai-profile-name') as HTMLInputElement).value.trim(),
      baseUrl: (document.getElementById('ai-base-url') as HTMLInputElement).value.trim(),
      apiKey: (document.getElementById('ai-api-key') as HTMLInputElement).value.trim(),
      model: (document.getElementById('ai-model') as HTMLInputElement).value.trim(),
      temperature: Number((document.getElementById('ai-temp') as HTMLInputElement).value) || 0.7,
      maxTokens: Number((document.getElementById('ai-max-tokens') as HTMLInputElement).value) || 320,
      historyTurns: Number((document.getElementById('ai-history-turns') as HTMLInputElement).value) || 8,
      weakModelGuardrails: (document.getElementById('ai-guardrails') as HTMLInputElement).checked
    });

    document.getElementById('btn-save-ai-only')?.addEventListener('click', async () => {
      const f = readAiForm();
      this.config = await window.petAPI.updateConfig({
        ai: {
          baseUrl: f.baseUrl,
          apiKey: f.apiKey,
          model: f.model,
          temperature: f.temperature,
          maxTokens: f.maxTokens,
          historyTurns: f.historyTurns,
          weakModelGuardrails: f.weakModelGuardrails
        }
      });
      this.toast('当前模型参数已保存');
    });

    document.getElementById('btn-save-ai-profile')?.addEventListener('click', async () => {
      const f = readAiForm();
      if (!f.baseUrl || !f.model) {
        this.toast('请填写 API Base URL 和模型名称');
        return;
      }
      const list = [...(this.config.aiProfiles ?? [])];
      const name = f.customName || f.model;
      let savedId = this.editingAiProfileId || '';
      if (savedId) {
        const idx = list.findIndex((p) => p.id === savedId);
        if (idx >= 0) {
          list[idx] = { ...list[idx], name, baseUrl: f.baseUrl, apiKey: f.apiKey, model: f.model, temperature: f.temperature, maxTokens: f.maxTokens, weakModelGuardrails: f.weakModelGuardrails };
        }
      } else {
        savedId = `prof-${Date.now().toString(36)}`;
        list.push({ id: savedId, name, baseUrl: f.baseUrl, apiKey: f.apiKey, model: f.model, temperature: f.temperature, maxTokens: f.maxTokens, weakModelGuardrails: f.weakModelGuardrails });
      }
      this.config = await window.petAPI.updateConfig({
        aiProfiles: list,
        activeAiProfileId: savedId,
        activeLocalModelId: '',
        ai: { baseUrl: f.baseUrl, apiKey: f.apiKey, model: f.model, temperature: f.temperature, maxTokens: f.maxTokens, historyTurns: f.historyTurns, weakModelGuardrails: f.weakModelGuardrails }
      });
      this.editingAiProfileId = null;
      (document.getElementById('ai-profile-name') as HTMLInputElement).value = '';
      const saveBtn = document.getElementById('btn-save-ai-profile');
      if (saveBtn) saveBtn.textContent = '保存为预设';
      document.getElementById('btn-cancel-edit-profile')?.classList.add('hidden');
      this.renderAiProfiles();
      this.toast(`已保存预设：${name}`);
    });

    // Local models buttons
    document.getElementById('btn-scan-local-dir')?.addEventListener('click', async () => {
      const found = await window.petAPI.scanLocalModelsDir();
      if (!found.length) {
        this.toast('未扫描到 .gguf 模型文件');
        return;
      }
      const existing = [...(this.config.localModels ?? [])];
      for (const item of found) {
        const idx = existing.findIndex((e) => e.id === item.id || (e.modelFilePath && e.modelFilePath === item.modelFilePath));
        if (idx >= 0) existing[idx] = item;
        else existing.push(item);
      }
      this.config = await window.petAPI.updateConfig({ localModels: existing });
      this.renderLocalModels();
      this.toast(`已导入 ${found.length} 个本地模型`);
    });

    document.getElementById('btn-probe-local-ports')?.addEventListener('click', async () => {
      const found = await window.petAPI.probeLocalServices();
      if (!found.length) {
        this.toast('未探测到正在运行的本地推理端口');
        return;
      }
      const existing = [...(this.config.localModels ?? [])];
      for (const probe of found) {
        const rt: LocalRuntimeType = probe.baseUrl.includes('5001') ? 'koboldcpp' : probe.baseUrl.includes('11434') ? 'ollama' : probe.baseUrl.includes('1234') ? 'lmstudio' : 'llamacpp';
        for (const m of probe.models.length ? probe.models : [RUNTIME_DEFAULTS[rt].model]) {
          if (!existing.some((e) => e.baseUrl === probe.baseUrl && e.model === m)) {
            existing.push({ id: `probe-${rt}-${Date.now().toString(36)}`, name: `${m} (${rt})`, runtime: rt, baseUrl: probe.baseUrl, model: m, apiKey: '' });
          }
        }
      }
      this.config = await window.petAPI.updateConfig({ localModels: existing });
      this.renderLocalModels();
      this.toast('端口探测完成');
    });

    const addForm = document.getElementById('local-add-form');
    document.getElementById('btn-toggle-add-local')?.addEventListener('click', () => {
      this.addLocalFormVisible = !this.addLocalFormVisible;
      addForm?.classList.toggle('hidden', !this.addLocalFormVisible);
    });
    document.getElementById('btn-cancel-add-local')?.addEventListener('click', () => {
      this.addLocalFormVisible = false;
      addForm?.classList.add('hidden');
    });
    document.getElementById('btn-pick-gguf')?.addEventListener('click', async () => {
      const c = await window.petAPI.pickLocalFile('model');
      if (c) (document.getElementById('lm-gguf') as HTMLInputElement).value = c;
    });
    document.getElementById('btn-pick-exe')?.addEventListener('click', async () => {
      const c = await window.petAPI.pickLocalFile('runner');
      if (c) (document.getElementById('lm-exe') as HTMLInputElement).value = c;
    });
    document.getElementById('btn-confirm-add-local')?.addEventListener('click', async () => {
      const name = (document.getElementById('lm-name') as HTMLInputElement).value.trim();
      const runtime = (document.getElementById('lm-runtime') as HTMLSelectElement).value as LocalRuntimeType;
      const baseUrl = (document.getElementById('lm-url') as HTMLInputElement).value.trim();
      const model = (document.getElementById('lm-model') as HTMLInputElement).value.trim();
      if (!baseUrl || !model) return;
      const entry: LocalModelEntry = {
        id: `local-${Date.now().toString(36)}`,
        name: name || model,
        runtime,
        baseUrl,
        model,
        apiKey: '',
        modelFilePath: (document.getElementById('lm-gguf') as HTMLInputElement).value.trim() || undefined,
        executablePath: (document.getElementById('lm-exe') as HTMLInputElement).value.trim() || undefined,
        launchArgs: (document.getElementById('lm-args') as HTMLInputElement).value.trim() || undefined
      };
      this.config = await window.petAPI.updateConfig({ localModels: [...(this.config.localModels ?? []), entry] });
      this.addLocalFormVisible = false;
      addForm?.classList.add('hidden');
      this.renderLocalModels();
      this.toast(`已添加本地模型：${entry.name}`);
    });
    document.getElementById('btn-stop-local')?.addEventListener('click', async () => {
      await window.petAPI.stopLocalModel();
      this.toast('本地服务已停止');
    });

    // ASR buttons
    document.getElementById('asr-provider')?.addEventListener('change', (ev) => {
      document.getElementById('asr-api-fields')?.classList.toggle('hidden', (ev.target as HTMLSelectElement).value !== 'whisper-api');
    });
    document.getElementById('btn-save-asr')?.addEventListener('click', async () => {
      this.config = await window.petAPI.updateConfig({
        asr: {
          enabled: (document.getElementById('asr-enabled') as HTMLInputElement).checked,
          provider: (document.getElementById('asr-provider') as HTMLSelectElement).value as ASRProviderType,
          baseUrl: (document.getElementById('asr-base-url') as HTMLInputElement).value.trim(),
          apiKey: (document.getElementById('asr-api-key') as HTMLInputElement).value.trim(),
          model: (document.getElementById('asr-model') as HTMLInputElement).value.trim(),
          language: (document.getElementById('asr-lang') as HTMLInputElement).value.trim()
        }
      });
      this.toast('语音识别配置已保存');
    });
  }

  /* ===================== TAB 4: SAFETY, WORKSPACE & WHITELIST ===================== */

  private renderSafetyView(container: HTMLElement): void {
    container.innerHTML = `
      <div class="settings-panel">
        <div class="panel-head">
          <div>
            <h2>工作区与安全</h2>
            <p>管理 OpenCode 内核、工作区审批边界、草稿目录与白名单。</p>
          </div>
        </div>

        <div class="st-card">
          <h3>OpenCode 底层内核与写入策略</h3>
          <div class="st-status-bar ${this.openCodeStatus?.running ? 'green' : ''}" id="oc-safety-status">
            ${escapeHtml(this.openCodeStatus?.message || '检测 OpenCode 内核状态')}
          </div>
          <div class="st-grid">
            <div class="st-field">
              <label>底层执行引擎</label>
              <select id="agent-engine-select">
                <option value="opencode" ${this.config.agent.engine !== 'legacy' ? 'selected' : ''}>OpenCode 2.6.6 内核（推荐）</option>
                <option value="legacy" ${this.config.agent.engine === 'legacy' ? 'selected' : ''}>内置回退引擎</option>
              </select>
            </div>
            <div class="st-field">
              <label>安全写入模式</label>
              <select id="agent-security-mode">
                <option value="workspace-approval" ${this.config.agent.securityMode !== 'conservative-draft' ? 'selected' : ''}>工作区交互审批（默认 · 变更前确认）</option>
                <option value="conservative-draft" ${this.config.agent.securityMode === 'conservative-draft' ? 'selected' : ''}>保守草稿模式（禁终端 · 仅写草稿）</option>
              </select>
            </div>
          </div>
          <div class="btn-group">
            <button class="st-btn primary sm" id="btn-save-oc-policy" type="button">应用策略</button>
            <button class="st-btn ghost sm" id="btn-restart-oc-now" type="button">${svgIcon('refresh', 13)}<span>重启内核</span></button>
          </div>
        </div>

        <div class="st-card">
          <h3>工作区与隔离浏览器</h3>
          <div class="st-grid">
            <div class="st-field full">
              <label>当前工作区目录（长报错报告输出至 DragonPet-Reports）</label>
              <div class="input-row">
                <input id="agent-workspace-dir" type="text" value="${escapeHtml(this.config.agent.activeWorkspaceDir || '')}" placeholder="未绑定（默认写入草稿目录）" />
                <button class="st-btn ghost sm" id="btn-pick-workspace" type="button">选择目录</button>
              </div>
            </div>
            <div class="st-field full">
              <label>专属草稿目录</label>
              <div class="input-row">
                <input id="agent-drafts-dir" type="text" value="${escapeHtml(this.config.agent.draftsDir || '')}" />
                <button class="st-btn ghost sm" id="btn-pick-drafts" type="button">浏览</button>
                <button class="st-btn ghost sm" id="btn-open-drafts" type="button">打开</button>
              </div>
            </div>
            <div class="st-field">
              <label>隔离浏览器引擎</label>
              <select id="agent-browser-engine">
                <option value="edge" ${this.config.agent.browserEngine !== 'chrome' ? 'selected' : ''}>Microsoft Edge（独立 Profile）</option>
                <option value="chrome" ${this.config.agent.browserEngine === 'chrome' ? 'selected' : ''}>Google Chrome（独立 Profile）</option>
              </select>
            </div>
            <div class="st-field">
              <label>操作</label>
              <div class="btn-group">
                <button class="st-btn primary sm" id="btn-save-ws-cfg" type="button">保存设置</button>
                <button class="st-btn ghost sm danger" id="btn-close-browser" type="button">关闭浏览器</button>
              </div>
            </div>
          </div>
        </div>

        <div class="st-card">
          <h3>应用与网址白名单</h3>
          <div class="st-list" id="whitelist-list"></div>
          <div class="st-subform">
            <div class="st-grid">
              <div class="st-field"><label>名称</label><input id="wl-name" type="text" placeholder="例如 VS Code / GitHub" /></div>
              <div class="st-field">
                <label>类型</label>
                <select id="wl-kind"><option value="app">本地应用</option><option value="url">网址</option></select>
              </div>
              <div class="st-field full">
                <label>程序路径或网址</label>
                <div class="input-row">
                  <input id="wl-target" type="text" />
                  <button class="st-btn ghost sm" id="btn-pick-wl-app" type="button">浏览程序</button>
                </div>
              </div>
              <div class="st-field full"><label>别名（逗号分隔，可选）</label><input id="wl-aliases" type="text" placeholder="vscode, code" /></div>
            </div>
            <div class="btn-group">
              <button class="st-btn primary sm" id="btn-add-whitelist" type="button">添加到白名单</button>
              <button class="st-btn ghost sm hidden" id="btn-cancel-edit-whitelist" type="button">取消编辑</button>
            </div>
          </div>
        </div>

        <div class="st-card">
          <div class="card-head-row">
            <h3>授权只读检索目录</h3>
            <button class="st-btn ghost xs" id="btn-add-search-dir" type="button">${svgIcon('plus', 13)}<span>添加目录</span></button>
          </div>
          <div class="st-list" id="search-dirs-list"></div>
        </div>
      </div>
    `;

    this.renderWhitelistItems();
    this.renderSearchDirs();

    document.getElementById('btn-save-oc-policy')?.addEventListener('click', async () => {
      const engine = (document.getElementById('agent-engine-select') as HTMLSelectElement)
        .value as AgentEngineType;
      const securityMode = (document.getElementById('agent-security-mode') as HTMLSelectElement)
        .value as SecurityMode;
      this.config = await window.petAPI.updateConfig({
        agent: { ...this.config.agent, engine, securityMode }
      });
      this.renderInspector();
      this.toast(
        securityMode === 'workspace-approval'
          ? '已切换为「工作区交互审批模式」'
          : '已切换为「极保守草稿模式」'
      );
    });

    document.getElementById('btn-restart-oc-now')?.addEventListener('click', async () => {
      this.toast('正在重启 OpenCode 2.6.6 内核...');
      this.openCodeStatus = await window.petAPI.restartOpenCode();
      const stEl = document.getElementById('oc-safety-status');
      if (stEl) {
        stEl.textContent = this.openCodeStatus.message;
        stEl.className = `st-status-bar ${this.openCodeStatus.running ? 'green' : ''}`;
      }
      this.renderInspector();
      this.toast(this.openCodeStatus.message);
    });

    document.getElementById('btn-pick-workspace')?.addEventListener('click', async () => {
      const c = await window.petAPI.pickWorkspaceDir();
      if (c) (document.getElementById('agent-workspace-dir') as HTMLInputElement).value = c;
    });
    document.getElementById('btn-pick-drafts')?.addEventListener('click', async () => {
      const c = await window.petAPI.pickDraftsDir();
      if (c) {
        (document.getElementById('agent-drafts-dir') as HTMLInputElement).value = c;
        this.config = await window.petAPI.updateConfig({ agent: { ...this.config.agent, draftsDir: c } });
        this.toast('已更新专属草稿目录');
      }
    });
    document.getElementById('btn-open-drafts')?.addEventListener('click', () => void window.petAPI.openDraftsFolder());
    document.getElementById('btn-close-browser')?.addEventListener('click', async () => {
      await window.petAPI.closeAutomationBrowser();
      this.toast('已关闭自动化浏览器');
    });
    document.getElementById('btn-save-ws-cfg')?.addEventListener('click', async () => {
      this.config = await window.petAPI.updateConfig({
        agent: {
          ...this.config.agent,
          activeWorkspaceDir: (document.getElementById('agent-workspace-dir') as HTMLInputElement).value.trim(),
          draftsDir: (document.getElementById('agent-drafts-dir') as HTMLInputElement).value.trim() || this.config.agent.draftsDir,
          browserEngine: (document.getElementById('agent-browser-engine') as HTMLSelectElement).value as BrowserEngineType
        }
      });
      this.toast('工作区与浏览器设置已保存');
    });

    document.getElementById('wl-target')?.addEventListener('input', (ev) => {
      const val = (ev.target as HTMLInputElement).value.trim().replace(/^["'“”‘’]+|["'“”‘’]+$/g, '');
      const kindSelect = document.getElementById('wl-kind') as HTMLSelectElement | null;
      if (!kindSelect) return;
      if (/^https?:\/\//i.test(val)) kindSelect.value = 'url';
      else if (/^[a-zA-Z]:[\\/]|\.(?:exe|lnk|bat|cmd)$/i.test(val)) kindSelect.value = 'app';
    });
    document.getElementById('btn-pick-wl-app')?.addEventListener('click', async () => {
      const c = await window.petAPI.pickWhitelistApp();
      if (!c) return;
      (document.getElementById('wl-target') as HTMLInputElement).value = c;
      (document.getElementById('wl-kind') as HTMLSelectElement).value = 'app';
      const nEl = document.getElementById('wl-name') as HTMLInputElement;
      if (!nEl.value.trim()) nEl.value = c.split(/[\\/]/).pop()?.replace(/\.(exe|lnk|bat|cmd)$/i, '') || '';
    });
    document.getElementById('btn-cancel-edit-whitelist')?.addEventListener('click', () => {
      this.resetWhitelistForm();
      this.renderWhitelistItems();
    });
    document.getElementById('btn-add-whitelist')?.addEventListener('click', async () => {
      const name = (document.getElementById('wl-name') as HTMLInputElement).value.trim();
      let kind = (document.getElementById('wl-kind') as HTMLSelectElement).value as 'app' | 'url';
      const target = (document.getElementById('wl-target') as HTMLInputElement).value.trim().replace(/^["'“”‘’]+|["'“”‘’]+$/g, '').trim();
      const aliases = (document.getElementById('wl-aliases') as HTMLInputElement).value.split(/[,，\s]+/).map((s) => s.trim()).filter(Boolean);
      if (!name || !target) {
        this.toast('请填写名称和目标路径/网址');
        return;
      }
      if (/^https?:\/\//i.test(target)) kind = 'url';
      const cur = this.config.agent.appWhitelist ?? [];
      const isEdit = Boolean(this.editingWhitelistId);
      const next = this.editingWhitelistId
        ? cur.map((w) => (w.id === this.editingWhitelistId ? { ...w, name, aliases, kind, target } : w))
        : [...cur, { id: `wl-${Date.now().toString(36)}`, name, aliases, kind, target, enabled: true }];
      this.config = await window.petAPI.updateConfig({ agent: { ...this.config.agent, appWhitelist: next } });
      this.resetWhitelistForm();
      this.renderWhitelistItems();
      this.toast(isEdit ? `已保存修改：${name}` : `已加入白名单：${name}`);
    });
    document.getElementById('btn-add-search-dir')?.addEventListener('click', async () => {
      const c = await window.petAPI.pickSearchDir();
      if (!c) return;
      const next = Array.from(new Set([...(this.config.agent.allowedSearchDirs ?? []), c]));
      this.config = await window.petAPI.updateConfig({ agent: { ...this.config.agent, allowedSearchDirs: next } });
      this.renderSearchDirs();
      this.toast('已新增授权搜索目录');
    });
  }

  private renderWhitelistItems(): void {
    const el = document.getElementById('whitelist-list');
    if (!el) return;
    const list = this.config.agent.appWhitelist ?? [];
    el.innerHTML = '';
    for (const item of list) {
      const row = document.createElement('div');
      row.className = `st-row ${this.editingWhitelistId === item.id ? 'active' : ''}`;
      row.innerHTML = `
        <div class="st-row-main">
          <div style="display:flex;align-items:center;gap:6px;">
            <input type="checkbox" ${item.enabled ? 'checked' : ''} data-wl-t />
            <span class="st-badge ${item.kind === 'url' ? 'blue' : ''}">${item.kind === 'url' ? '网址' : '应用'}</span>
            <strong>${escapeHtml(item.name)}</strong>
            ${item.aliases.length ? `<small class="st-meta">别名: ${escapeHtml(item.aliases.join(', '))}</small>` : ''}
          </div>
          <span><code>${escapeHtml(item.target)}</code></span>
        </div>
        <div class="btn-group">
          <button class="st-btn ghost xs" data-wl-e>编辑</button>
          <button class="st-btn ghost xs danger" data-wl-d>删除</button>
        </div>
      `;
      row.querySelector('[data-wl-t]')?.addEventListener('change', async (ev) => {
        const checked = (ev.target as HTMLInputElement).checked;
        const next = (this.config.agent.appWhitelist ?? []).map((w) => (w.id === item.id ? { ...w, enabled: checked } : w));
        this.config = await window.petAPI.updateConfig({ agent: { ...this.config.agent, appWhitelist: next } });
      });
      row.querySelector('[data-wl-e]')?.addEventListener('click', () => {
        this.editingWhitelistId = item.id;
        (document.getElementById('wl-name') as HTMLInputElement).value = item.name;
        const clean = item.target.trim().replace(/^["'“”‘’]+|["'“”‘’]+$/g, '');
        (document.getElementById('wl-kind') as HTMLSelectElement).value = /^https?:\/\//i.test(clean) ? 'url' : item.kind;
        (document.getElementById('wl-target') as HTMLInputElement).value = clean;
        (document.getElementById('wl-aliases') as HTMLInputElement).value = item.aliases.join(', ');
        const btn = document.getElementById('btn-add-whitelist');
        if (btn) btn.textContent = '保存修改';
        document.getElementById('btn-cancel-edit-whitelist')?.classList.remove('hidden');
        this.renderWhitelistItems();
      });
      row.querySelector('[data-wl-d]')?.addEventListener('click', async () => {
        if (this.editingWhitelistId === item.id) this.resetWhitelistForm();
        const next = (this.config.agent.appWhitelist ?? []).filter((w) => w.id !== item.id);
        this.config = await window.petAPI.updateConfig({ agent: { ...this.config.agent, appWhitelist: next } });
        this.renderWhitelistItems();
      });
      el.appendChild(row);
    }
  }

  private resetWhitelistForm(): void {
    this.editingWhitelistId = null;
    (document.getElementById('wl-name') as HTMLInputElement | null) && ((document.getElementById('wl-name') as HTMLInputElement).value = '');
    (document.getElementById('wl-target') as HTMLInputElement | null) && ((document.getElementById('wl-target') as HTMLInputElement).value = '');
    (document.getElementById('wl-aliases') as HTMLInputElement | null) && ((document.getElementById('wl-aliases') as HTMLInputElement).value = '');
    const btn = document.getElementById('btn-add-whitelist');
    if (btn) btn.textContent = '添加到白名单';
    document.getElementById('btn-cancel-edit-whitelist')?.classList.add('hidden');
  }

  private renderSearchDirs(): void {
    const el = document.getElementById('search-dirs-list');
    if (!el) return;
    const dirs = this.config.agent.allowedSearchDirs ?? [];
    el.innerHTML = '';
    for (const d of dirs) {
      const row = document.createElement('div');
      row.className = 'st-row';
      row.innerHTML = `<code>${escapeHtml(d)}</code><button class="st-btn ghost xs danger">移除</button>`;
      row.querySelector('button')?.addEventListener('click', async () => {
        const next = (this.config.agent.allowedSearchDirs ?? []).filter((x) => x !== d);
        this.config = await window.petAPI.updateConfig({ agent: { ...this.config.agent, allowedSearchDirs: next } });
        this.renderSearchDirs();
      });
      el.appendChild(row);
    }
  }

  /* ===================== TAB 5: PET MODS & SHORTCUTS ===================== */

  private renderPetAndShortcutsView(container: HTMLElement): void {
    container.innerHTML = `
      <div class="settings-panel">
        <div class="panel-head">
          <div>
            <h2>桌宠与快捷键</h2>
            <p>管理角色 Mod、显示行为以及防冲突全局快捷键。</p>
          </div>
        </div>

        <div class="st-card">
          <div class="card-head-row">
            <h3>全局快捷键</h3>
            <button class="st-btn ghost xs" id="btn-reset-shortcuts" type="button">${svgIcon('refresh', 13)}<span>恢复默认</span></button>
          </div>
          <div class="st-list" id="shortcut-list"></div>
        </div>

        <div class="st-card">
          <div class="card-head-row">
            <h3>角色 Mod</h3>
            <div class="btn-group">
              <button class="st-btn ghost xs" id="btn-open-mods" type="button">打开目录</button>
              <button class="st-btn ghost xs" id="btn-pick-mods" type="button">指定目录</button>
              <button class="st-btn ghost xs" id="btn-reload-mods" type="button">${svgIcon('refresh', 13)}<span>刷新</span></button>
            </div>
          </div>
          <div class="st-list" id="mod-list"></div>
        </div>

        <div class="st-card">
          <h3>显示与行为</h3>
          <div class="st-grid">
            <div class="st-field">
              <label>行为模式</label>
              <select id="cfg-behavior-mode">
                <option value="auto" ${this.config.behaviorMode === 'auto' ? 'selected' : ''}>自主漫步</option>
                <option value="stay" ${this.config.behaviorMode === 'stay' ? 'selected' : ''}>原地待机</option>
                <option value="sleep" ${this.config.behaviorMode === 'sleep' ? 'selected' : ''}>打盹</option>
              </select>
            </div>
            <div class="st-field"><label>缩放比例 (0.6 - 1.6)</label><input id="cfg-scale" type="number" min="0.6" max="1.6" step="0.1" value="${this.config.scale}" /></div>
            <div class="st-field"><label>待机气泡间隔（秒）</label><input id="cfg-chatter-sec" type="number" min="10" max="600" value="${this.config.autoChatterIntervalSec}" /></div>
          </div>
          <label class="st-check"><input id="cfg-always-top" type="checkbox" ${this.config.alwaysOnTop ? 'checked' : ''} /> 始终置顶显示</label>
          <label class="st-check"><input id="agent-show-overlay" type="checkbox" ${this.config.agent.showSystemOverlay !== false ? 'checked' : ''} /> 常驻显示 CPU 与内存监测条</label>
          <label class="st-check"><input id="cfg-chatter-enabled" type="checkbox" ${this.config.autoChatterEnabled ? 'checked' : ''} /> 开启待机随机气泡</label>
          <label class="st-check"><input id="cfg-click-lock" type="checkbox" ${this.config.clickThroughLocked ? 'checked' : ''} /> 鼠标穿透锁定</label>
          <div class="btn-group">
            <button class="st-btn primary sm" id="btn-save-pet-cfg" type="button">保存显示设置</button>
          </div>
        </div>
      </div>
    `;

    this.renderShortcutList();
    this.renderModItems();

    document.getElementById('btn-reset-shortcuts')?.addEventListener('click', async () => {
      this.cancelShortcutRecording();
      this.config = await window.petAPI.resetDefaultShortcuts();
      this.agentDashboard = await window.petAPI.getAgentDashboard();
      this.renderShortcutList();
      this.toast('已恢复默认安全快捷键');
    });
    document.getElementById('btn-open-mods')?.addEventListener('click', () => void window.petAPI.openModsFolder());
    document.getElementById('btn-pick-mods')?.addEventListener('click', async () => {
      const c = await window.petAPI.pickModsFolder();
      if (c) {
        const init = await window.petAPI.getInitData();
        this.config = init.config;
        this.mods = init.mods;
        this.renderModItems();
      }
    });
    document.getElementById('btn-reload-mods')?.addEventListener('click', async () => {
      this.mods = await window.petAPI.reloadMods();
      this.renderModItems();
      this.toast(`已扫描到 ${this.mods.length} 个 Mod`);
    });
    document.getElementById('btn-save-pet-cfg')?.addEventListener('click', async () => {
      this.config = await window.petAPI.updateConfig({
        behaviorMode: (document.getElementById('cfg-behavior-mode') as HTMLSelectElement).value as AppConfig['behaviorMode'],
        scale: Number((document.getElementById('cfg-scale') as HTMLInputElement).value) || 1,
        autoChatterIntervalSec: Number((document.getElementById('cfg-chatter-sec') as HTMLInputElement).value) || 45,
        alwaysOnTop: (document.getElementById('cfg-always-top') as HTMLInputElement).checked,
        autoChatterEnabled: (document.getElementById('cfg-chatter-enabled') as HTMLInputElement).checked,
        clickThroughLocked: (document.getElementById('cfg-click-lock') as HTMLInputElement).checked,
        agent: {
          ...this.config.agent,
          showSystemOverlay: (document.getElementById('agent-show-overlay') as HTMLInputElement).checked
        }
      });
      this.toast('桌宠显示设置已保存');
    });
  }

  private renderModItems(): void {
    const el = document.getElementById('mod-list');
    if (!el) return;
    el.innerHTML = '';
    for (const mod of this.mods) {
      const active = mod.manifest.id === this.config.activeModId;
      const row = document.createElement('div');
      row.className = `st-row ${active ? 'active' : ''}`;
      row.innerHTML = `
        <div class="st-row-main">
          <strong>${escapeHtml(mod.manifest.name)} (${escapeHtml(mod.manifest.version)})</strong>
          <span>${escapeHtml(mod.manifest.description)} · ${mod.isBuiltin ? '内置' : '外部Mod'}</span>
        </div>
        <button class="st-btn ${active ? 'ghost' : 'primary'} xs">${active ? '使用中' : '切换'}</button>
      `;
      row.querySelector('button')?.addEventListener('click', async () => {
        this.config = await window.petAPI.updateConfig({ activeModId: mod.manifest.id });
        this.renderModItems();
        this.renderSidebar();
        this.toast(`已切换角色：${mod.manifest.name}`);
      });
      el.appendChild(row);
    }
  }

  private renderShortcutList(): void {
    const el = document.getElementById('shortcut-list');
    if (!el) return;
    el.innerHTML = '';
    const statusMap = new Map(
      (this.agentDashboard?.shortcutStatuses ?? []).map((s) => [s.action, s])
    );

    for (const meta of SHORTCUT_ITEMS) {
      const st = statusMap.get(meta.action);
      const curAcc = this.config.agent.shortcuts?.[meta.action] ?? '';
      const isRec = this.recordingShortcutAction === meta.action;
      const badgeCls = st?.conflict ? 'danger' : st?.registered ? 'green' : '';
      const badgeTxt = st
        ? st.conflict
          ? st.message
          : st.registered
            ? '已生效'
            : st.message
        : curAcc
          ? '待注册'
          : '未设置';

      const row = document.createElement('div');
      row.className = `st-row ${st?.conflict ? 'danger-row' : ''}`;
      row.innerHTML = `
        <div class="st-row-main">
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
            <strong>${escapeHtml(meta.label)}</strong>
            <span class="st-badge ${badgeCls}">${escapeHtml(badgeTxt)}</span>
          </div>
        </div>
        <div class="btn-group">
          <button type="button" class="st-key-btn ${isRec ? 'recording' : ''}" data-sc-rec>
            ${isRec ? '按下组合键 (Esc取消)...' : escapeHtml(curAcc || '点击录制')}
          </button>
          <button type="button" class="st-btn ghost xs" data-sc-clr>清空</button>
        </div>
      `;
      row.querySelector('[data-sc-rec]')?.addEventListener('click', () => this.beginShortcutRecording(meta.action));
      row.querySelector('[data-sc-clr]')?.addEventListener('click', async () => {
        this.cancelShortcutRecording();
        this.config = await window.petAPI.updateConfig({
          agent: { ...this.config.agent, shortcuts: { ...this.config.agent.shortcuts, [meta.action]: '' } }
        });
        this.agentDashboard = await window.petAPI.getAgentDashboard();
        this.renderShortcutList();
      });
      el.appendChild(row);
    }
  }

  /* ===================== TAB 6: MEMORY & REMINDERS ===================== */

  private renderMemoryView(container: HTMLElement): void {
    container.innerHTML = `
      <div class="settings-panel">
        <div class="panel-head">
          <div>
            <h2>记忆与提醒</h2>
            <p>跨重启持久化个人记忆、定时提醒与后台资源巡检。</p>
          </div>
        </div>

        <div class="st-card">
          <div class="card-head-row">
            <h3>长期记忆</h3>
            <button class="st-btn ghost xs danger" id="btn-clear-memories" type="button">清空全部</button>
          </div>
          <div class="input-row">
            <input id="mem-input" type="text" placeholder="记录一条备忘或个人偏好" />
            <select id="mem-category" style="width:96px;"><option value="note">备忘</option><option value="profile">画像</option><option value="preference">偏好</option></select>
            <button class="st-btn primary sm" id="btn-add-memory" type="button">写入</button>
          </div>
          <div class="st-list" id="agent-memory-list"></div>
        </div>

        <div class="st-card">
          <h3>定时提醒与番茄钟</h3>
          <div class="st-list" id="agent-reminder-list"></div>
        </div>

        <div class="st-card">
          <h3>主动关怀阈值</h3>
          <label class="st-check"><input id="care-enabled" type="checkbox" ${this.config.agent.proactiveCare.enabled ? 'checked' : ''} /> 开启 CPU/内存高负载预警与深夜提醒</label>
          <div class="st-grid">
            <div class="st-field"><label>CPU 阈值 (%)</label><input id="care-cpu" type="number" min="50" max="99" value="${this.config.agent.proactiveCare.cpuThresholdPercent}" /></div>
            <div class="st-field"><label>内存阈值 (%)</label><input id="care-mem" type="number" min="50" max="99" value="${this.config.agent.proactiveCare.memoryThresholdPercent}" /></div>
            <div class="st-field"><label>深夜提醒起始小时</label><input id="care-night" type="number" min="19" max="23" value="${this.config.agent.proactiveCare.lateNightHour}" /></div>
            <div class="st-field"><label>冷却防抖（分钟）</label><input id="care-cooldown" type="number" min="5" max="180" value="${this.config.agent.proactiveCare.cooldownMinutes}" /></div>
          </div>
          <div class="btn-group">
            <button class="st-btn primary sm" id="btn-save-care" type="button">保存策略</button>
          </div>
        </div>
      </div>
    `;

    this.renderMemoryAndReminders();

    document.getElementById('btn-add-memory')?.addEventListener('click', async () => {
      const inp = document.getElementById('mem-input') as HTMLInputElement;
      const cat = (document.getElementById('mem-category') as HTMLSelectElement).value as MemoryCategory;
      if (!inp.value.trim()) return;
      await window.petAPI.addMemory(inp.value.trim(), cat, cat === 'profile' ? 5 : 3);
      inp.value = '';
      this.toast('已写入长期记忆');
    });
    document.getElementById('btn-clear-memories')?.addEventListener('click', async () => {
      await window.petAPI.clearMemories();
      this.toast('已清空全部长期记忆');
    });
    document.getElementById('btn-save-care')?.addEventListener('click', async () => {
      this.config = await window.petAPI.updateConfig({
        agent: {
          ...this.config.agent,
          proactiveCare: {
            ...this.config.agent.proactiveCare,
            enabled: (document.getElementById('care-enabled') as HTMLInputElement).checked,
            cpuThresholdPercent: Number((document.getElementById('care-cpu') as HTMLInputElement).value) || 88,
            memoryThresholdPercent: Number((document.getElementById('care-mem') as HTMLInputElement).value) || 88,
            lateNightHour: Number((document.getElementById('care-night') as HTMLInputElement).value) || 23,
            cooldownMinutes: Number((document.getElementById('care-cooldown') as HTMLInputElement).value) || 20
          }
        }
      });
      this.toast('主动关怀策略已保存');
    });
  }

  private renderMemoryAndReminders(): void {
    const memEl = document.getElementById('agent-memory-list');
    if (memEl) {
      const list = this.agentDashboard?.memories ?? [];
      memEl.innerHTML = '';
      if (!list.length) {
        memEl.innerHTML = '<div class="st-empty">暂无长期记忆。</div>';
      } else {
        for (const m of list.slice(0, 20)) {
          const row = document.createElement('div');
          row.className = 'st-row';
          row.innerHTML = `<div class="st-row-main"><strong>${escapeHtml(m.content)}</strong><span>分类: ${escapeHtml(m.category)} · 重要度 ${m.importance}/5</span></div><button class="st-btn ghost xs danger">遗忘</button>`;
          row.querySelector('button')?.addEventListener('click', () => void window.petAPI.deleteMemory(m.id));
          memEl.appendChild(row);
        }
      }
    }
    const remEl = document.getElementById('agent-reminder-list');
    if (remEl) {
      const list = this.agentDashboard?.reminders ?? [];
      remEl.innerHTML = '';
      if (!list.length) {
        remEl.innerHTML = '<div class="st-empty">暂无定时提醒。</div>';
      } else {
        for (const r of list.slice(0, 12)) {
          const tStr = new Date(r.triggerAt).toLocaleTimeString('zh-CN', { hour12: false });
          const row = document.createElement('div');
          row.className = 'st-row';
          row.innerHTML = `<div class="st-row-main"><div class="row-title-line">${svgIcon('clock', 14)}<strong>${escapeHtml(r.title)}</strong><span class="st-badge">${r.kind === 'pomodoro' ? '番茄钟' : '提醒'}</span></div><small class="tabular-nums">触发时间 ${tStr} · ${r.status === 'pending' ? '等待中' : r.status === 'fired' ? '已触发' : '已取消'}</small></div>${r.status === 'pending' ? '<button class="st-btn ghost xs danger">取消</button>' : ''}`;
          row.querySelector('button')?.addEventListener('click', () => void window.petAPI.cancelReminder(r.id));
          remEl.appendChild(row);
        }
      }
    }
  }

  /* ===================== TAB 7: TOOL PERMISSIONS & TRACE LOG ===================== */

  private renderTracesView(container: HTMLElement): void {
    const t = this.config.agent.tools;
    container.innerHTML = `
      <div class="settings-panel">
        <div class="panel-head">
          <div>
            <h2>工具日志与权限</h2>
            <p>配置工具授权范围并实时审计每次工具调用。</p>
          </div>
          <button class="st-btn primary sm" id="btn-save-agent-perms" type="button">保存权限</button>
        </div>

        <div class="st-card">
          <div class="st-grid">
            <div class="st-field">
              <label>工具调用协议</label>
              <select id="agent-calling-mode">
                <option value="auto" ${this.config.agent.toolCallingMode === 'auto' ? 'selected' : ''}>自动适配（优先 Native）</option>
                <option value="native" ${this.config.agent.toolCallingMode === 'native' ? 'selected' : ''}>标准 OpenAI Function Calling</option>
                <option value="prompt-fallback" ${this.config.agent.toolCallingMode === 'prompt-fallback' ? 'selected' : ''}>Prompt-Fallback 协议</option>
              </select>
            </div>
            <div class="st-field"><label>单次最大工具步数 (1 - 5)</label><input id="agent-max-steps" type="number" min="1" max="5" value="${this.config.agent.maxToolSteps}" /></div>
            <div class="st-field"><label>默认天气城市</label><input id="agent-default-city" type="text" value="${escapeHtml(this.config.agent.defaultCity)}" /></div>
            <div class="st-field">
              <label>常规开关</label>
              <label class="st-check"><input id="agent-enabled" type="checkbox" ${this.config.agent.enabled ? 'checked' : ''} /> 启用工具调度</label>
              <label class="st-check"><input id="agent-tts" type="checkbox" ${this.config.agent.ttsEnabled ? 'checked' : ''} /> 开启回复与提醒语音朗读 (TTS)</label>
            </div>
          </div>
          <div class="perm-grid">
            <label class="st-check"><input id="tool-skills" type="checkbox" ${t.skills !== false ? 'checked' : ''} /> 外部技能读取 (read_skill)</label>
            <label class="st-check"><input id="tool-vision" type="checkbox" ${t.screenVision !== false ? 'checked' : ''} /> 屏幕视觉诊断 (capture_screen)</label>
            <label class="st-check"><input id="tool-file" type="checkbox" ${t.fileWorkspace !== false ? 'checked' : ''} /> 只读文件与草稿写入 (VS Code)</label>
            <label class="st-check"><input id="tool-browser" type="checkbox" ${t.browserAutomation !== false ? 'checked' : ''} /> 隔离浏览器调试 (Edge/Chrome)</label>
            <label class="st-check"><input id="tool-desktop" type="checkbox" ${t.desktopAction !== false ? 'checked' : ''} /> 白名单应用启动与文件检索</label>
            <label class="st-check"><input id="tool-memory" type="checkbox" ${t.memory !== false ? 'checked' : ''} /> 长期记忆读写</label>
            <label class="st-check"><input id="tool-reminders" type="checkbox" ${t.reminders ? 'checked' : ''} /> 定时提醒与番茄钟</label>
            <label class="st-check"><input id="tool-sysmon" type="checkbox" ${t.systemMonitor ? 'checked' : ''} /> 本机 CPU 与内存监控</label>
            <label class="st-check"><input id="tool-clipboard" type="checkbox" ${t.clipboard ? 'checked' : ''} /> 剪贴板读取</label>
            <label class="st-check"><input id="tool-webinfo" type="checkbox" ${t.webInfo ? 'checked' : ''} /> 实时时间与天气</label>
          </div>
        </div>

        <div class="st-card terminal-card">
          <div class="terminal-card-bar">
            <h3>${statusDot('ok')}<span>TRACE.LOG · 调用追踪</span></h3>
            <button class="perm-dark-btn reject" id="btn-clear-traces" type="button">清空日志</button>
          </div>
          <div class="terminal-card-body">
            <div class="st-list" id="agent-trace-list"></div>
          </div>
        </div>
      </div>
    `;

    this.renderTraceList();

    document.getElementById('btn-clear-traces')?.addEventListener('click', async () => {
      await window.petAPI.clearAgentTraces();
      this.toast('已清空调用日志');
    });
    document.getElementById('btn-save-agent-perms')?.addEventListener('click', async () => {
      this.config = await window.petAPI.updateConfig({
        agent: {
          ...this.config.agent,
          enabled: (document.getElementById('agent-enabled') as HTMLInputElement).checked,
          toolCallingMode: (document.getElementById('agent-calling-mode') as HTMLSelectElement).value as AgentToolCallingMode,
          maxToolSteps: Math.max(1, Math.min(5, Number((document.getElementById('agent-max-steps') as HTMLInputElement).value) || 4)),
          defaultCity: (document.getElementById('agent-default-city') as HTMLInputElement).value.trim() || '北京',
          ttsEnabled: (document.getElementById('agent-tts') as HTMLInputElement).checked,
          tools: {
            skills: (document.getElementById('tool-skills') as HTMLInputElement).checked,
            screenVision: (document.getElementById('tool-vision') as HTMLInputElement).checked,
            fileWorkspace: (document.getElementById('tool-file') as HTMLInputElement).checked,
            browserAutomation: (document.getElementById('tool-browser') as HTMLInputElement).checked,
            desktopAction: (document.getElementById('tool-desktop') as HTMLInputElement).checked,
            memory: (document.getElementById('tool-memory') as HTMLInputElement).checked,
            reminders: (document.getElementById('tool-reminders') as HTMLInputElement).checked,
            systemMonitor: (document.getElementById('tool-sysmon') as HTMLInputElement).checked,
            clipboard: (document.getElementById('tool-clipboard') as HTMLInputElement).checked,
            webInfo: (document.getElementById('tool-webinfo') as HTMLInputElement).checked
          }
        }
      });
      this.toast('Agent 引擎与工具权限已保存');
    });
  }

  private renderTraceList(): void {
    const el = document.getElementById('agent-trace-list');
    if (!el) return;
    const traces = this.agentDashboard?.traces ?? [];
    el.innerHTML = '';
    if (!traces.length) {
      el.innerHTML = '<div class="st-empty">暂无工具调用记录。</div>';
      return;
    }
    for (const t of traces.slice(0, 30)) {
      const ts = new Date(t.timestamp).toLocaleTimeString('zh-CN', { hour12: false });
      const row = document.createElement('div');
      row.className = `st-row ${t.ok ? '' : 'danger-row'}`;
      row.innerHTML = `
        <div class="st-row-main">
          <div class="row-title-line">
            <span class="st-badge ${t.ok ? 'green' : 'danger'}">${statusDot(t.ok ? 'ok' : 'err')}<span>${escapeHtml(t.toolName)}</span></span>
            <span class="st-badge">${escapeHtml(t.mode)}</span>
            <small class="st-meta tabular-nums">${ts} · ${t.durationMs} ms</small>
          </div>
          <div class="trace-summary">${escapeHtml(t.resultSummary)}</div>
          <small><code>${escapeHtml(JSON.stringify(t.args ?? {}))}</code></small>
        </div>
      `;
      el.appendChild(row);
    }
  }

  /* ===================== SHARED HELPERS ===================== */

  private async activateCloudProfile(profile: AIModelProfile): Promise<void> {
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
        weakModelGuardrails: profile.weakModelGuardrails ?? this.config.ai.weakModelGuardrails
      }
    });
    this.renderAiProfiles();
    this.renderLocalModels();
    this.renderSidebar();
    this.renderInspector();
    this.toast(`已切换模型：${profile.name}`);
  }

  private async activateLocalModel(entry: LocalModelEntry): Promise<void> {
    this.config = await window.petAPI.updateConfig({
      activeAiProfileId: '',
      activeLocalModelId: entry.id,
      ai: { ...this.config.ai, baseUrl: entry.baseUrl, apiKey: entry.apiKey ?? '', model: entry.model }
    });
    this.renderAiProfiles();
    this.renderLocalModels();
    this.renderSidebar();
    this.renderInspector();
    this.toast(`已切换本地模型：${entry.name}`);
  }

  private getActiveModelShortName(): string {
    const p = (this.config.aiProfiles ?? []).find(
      (x) => x.id === this.config.activeAiProfileId || (x.baseUrl === this.config.ai.baseUrl && x.model === this.config.ai.model)
    );
    if (p) return p.name;
    const l = (this.config.localModels ?? []).find(
      (x) => x.id === this.config.activeLocalModelId || (x.baseUrl === this.config.ai.baseUrl && x.model === this.config.ai.model)
    );
    if (l) return l.name.slice(0, 18);
    return (this.config.ai.model || '未配置模型').split('/').pop() || '未配置模型';
  }

  private cancelShortcutRecording(): void {
    if (this.keyRecorderHandler) {
      window.removeEventListener('keydown', this.keyRecorderHandler, true);
      this.keyRecorderHandler = null;
    }
    this.recordingShortcutAction = null;
  }

  private beginShortcutRecording(action: ShortcutActionId): void {
    this.cancelShortcutRecording();
    this.recordingShortcutAction = action;
    this.renderShortcutList();

    const handler = (ev: KeyboardEvent) => {
      ev.preventDefault();
      ev.stopPropagation();
      if (ev.key === 'Escape') {
        this.cancelShortcutRecording();
        this.renderShortcutList();
        return;
      }
      if (['Control', 'Shift', 'Alt', 'Meta'].includes(ev.key)) return;
      const mainKey = this.mapKeyboardEventToKey(ev);
      if (!mainKey) return;
      const parts: string[] = [];
      if (ev.ctrlKey || ev.metaKey) parts.push('CommandOrControl');
      if (ev.altKey) parts.push('Alt');
      if (ev.shiftKey) parts.push('Shift');
      parts.push(mainKey);
      const accelerator = parts.join('+');
      this.cancelShortcutRecording();
      void (async () => {
        this.config = await window.petAPI.updateConfig({
          agent: { ...this.config.agent, shortcuts: { ...this.config.agent.shortcuts, [action]: accelerator } }
        });
        this.agentDashboard = await window.petAPI.getAgentDashboard();
        this.renderShortcutList();
        this.toast(`快捷键已更新：${accelerator}`);
      })();
    };
    this.keyRecorderHandler = handler;
    window.addEventListener('keydown', handler, true);
  }

  private mapKeyboardEventToKey(ev: KeyboardEvent): string | null {
    if (/^Key([A-Z])$/.test(ev.code)) return ev.code.slice(3);
    if (/^Digit([0-9])$/.test(ev.code)) return ev.code.slice(5);
    if (/^F([1-9]|1[0-2])$/.test(ev.code)) return ev.code;
    const map: Record<string, string> = {
      Space: 'Space', Minus: '-', Equal: '=', BracketLeft: '[', BracketRight: ']',
      Semicolon: ';', Quote: "'", Comma: ',', Period: '.', Slash: '/', Backquote: '`'
    };
    return map[ev.code] ?? null;
  }

  private formatRelativeTime(ts: number): string {
    const diffMin = Math.max(0, Math.floor((Date.now() - ts) / 60000));
    if (diffMin < 1) return '刚刚';
    if (diffMin < 60) return `${diffMin}m`;
    const h = Math.floor(diffMin / 60);
    if (h < 24) return `${h}h`;
    return `${Math.floor(h / 24)}d`;
  }

  private toast(msg: string): void {
    const el = document.getElementById('save-toast');
    if (!el) return;
    el.textContent = msg;
    window.setTimeout(() => {
      if (el.textContent === msg) el.textContent = '';
    }, 3200);
  }
}
